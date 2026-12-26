import { state as controls } from './control.js';
import { permitsReports } from './adam.js';
import { Chess } from 'chess.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError, bad, nowIso } from './util.js';
import { isUniqueViolation } from './db.js';
import { bots, coaches, botMove, guidance, gain, pairSummary } from './chess-coach.js';
import { control, pools, settleRatings, standings, focusReport } from './chess-league.js';
import { START_RATING } from './glicko.js';
import { checkStatuses } from './chess-checks.js';
import { trackCase,trackGame } from './chess-fair-worker.js';
import { isBlockedEither } from './users.js';

const iso = ms => new Date(ms).toISOString();
const conflict = () => new HttpError(409, 'Позиция изменилась. Обновите партию.');
const missing = () => new HttpError(404, 'Партия не найдена.');
const lookup = `SELECT g.*, w.username AS white_name, b.username AS black_name,w.chess_region AS wr,b.chess_region AS br FROM chess_games g
  JOIN users w ON w.id = g.white_id LEFT JOIN users b ON b.id = g.black_id`;
const seats = g => [g.white_id, g.black_id].filter(Boolean);
const side = (g, uid) => uid === g.white_id ? (g.human_side || 'w') : uid === g.black_id ? 'b' : null;
const turn = g => g.fen.split(' ')[1];
const clock = g => turn(g) === 'w' ? 'white_ms' : 'black_ms';
const notify = (hub, g) => hub.emit(seats(g), { t: 'chess', id: g.id, version: g.version, state: g.state });
const get = (db, id) => db.get(lookup + ' WHERE g.id = ?', [id]);
const active = (db, uid) => db.get(lookup + ' JOIN chess_seats s ON s.game_id = g.id WHERE s.user_id = ?', [uid]);
export const restriction = async (db, uid) => (await db.get(
  "SELECT MAX(restricted_until) AS until_at FROM chess_cases WHERE player_id = ? AND status = 'limited' AND restricted_until > ?",
  [uid, nowIso()])).until_at;

function summary(g, uid) {
  const rating=g.rating_result ? JSON.parse(g.rating_result)[side(g,uid)] : null;
  return { pace:g.pace, pool:control(g.pace).pool, rated:!!g.rated, rating, drawBy:g.draw_by, botDue:g.bot_due,
    id: g.id, state: g.state, mode: g.mode, bot: g.bot_id, coach: g.coach_id, color: side(g, uid), white: g.white_name, black: g.black_name,
    result: g.result, reason: g.reason, at: g.updated_at, version: g.version };
}
export function position(g, uid) {
  const moves = JSON.parse(g.moves);
  const chess = new Chess(g.fen);
  const hold=g.hold_until>nowIso()?JSON.parse(g.hold_reason):null;
  const legal = !hold && g.state === 'active' && chess.turn() === side(g, uid)
    ? chess.moves({ verbose: true }).map(m => m.lan) : [];
  const echo = g.echo && JSON.parse(g.echo);
  return { ...summary(g, uid), region:uid===g.white_id?g.br:g.wr,
    pause:hold?{until:g.hold_until,signals:uid===hold.player?hold.signals:[]}:null, echo, alternative: echo && moves.length >= echo.ply + 2
    ? pairSummary(moves.slice(echo.ply, echo.ply + 2)) : null, room: g.room, fen: g.fen, check: chess.isCheck(), legal,
    replay: g.state === 'finished' ? moves.map(({at,...move})=>move) : undefined,
    moves: moves.map(m => m.san), last: moves.at(-1)?.lan, deadline: g.deadline,
    clocks: { w: g.white_ms, b: g.black_ms }, now: Date.now() };
}

// Store the move, clocks and seat release together. A stale request can never finish a new game.
async function save(tx, g) {
  const updated = await tx.run(`UPDATE chess_games SET state=?, version=version+1, fen=?, moves=?,
    white_ms=?, black_ms=?, updated_at=?, deadline=?, result=?, reason=?, black_id=?, room=?, echo=?, bot_due=?, draw_by=?
    WHERE id=? AND version=?`, [g.state, g.fen, g.moves, g.white_ms, g.black_ms, g.updated_at,
    g.deadline, g.result, g.reason, g.black_id, g.room, g.echo, g.bot_due, g.draw_by, g.id, g.version]);
  if (!updated.changes) throw conflict();
  g.version++;
  await trackGame(tx,g);
  if (g.state === 'finished') {
    await settleRatings(tx,g);
    await tx.run('DELETE FROM chess_seats WHERE game_id=?', [g.id]);
  }
}
function finish(g, reason, result = '*') {
  Object.assign(g, { state: 'finished', result, reason, room: null, bot_due:null, draw_by:null, updated_at: nowIso(), deadline: null });
}
const wins = color => color === 'w' ? '1-0' : '0-1';
const due = g => g.deadline && g.deadline <= nowIso();
function timeout(g) {
  if (g.state === 'waiting') return finish(g, 'expired');
  const winner = turn(g) === 'w' ? 'b' : 'w';
  const pieces = new Chess(g.fen).board().flat().filter(Boolean);
  const material = pieces.filter(p => p.color === winner && p.type !== 'k');
  const drawn = !material.length || (material.length === 1 && 'bn'.includes(material[0].type)
    && pieces.every(p => p.color === winner || p.type === 'k'));
  g[clock(g)] = 0;
  finish(g, 'time', drawn ? '1/2-1/2' : wins(winner));
}

// A persisted bot deadline survives a reload, tab suspension or a server restart.
// The client cannot speed it up. Charge its thinking time only to the bot.
function think(style, available) {
  const base={pip:1500,fox:1750,atlas:2100,lynx:2400}[style];
  return Math.min(Math.max(100,available-100),base+Math.floor(Math.random()*1200));
}
async function advance(ctx,g) {
  if (!g || g.state==='finished') return g;
  const { db,hub }=ctx;
  const now=nowIso();
  if (g.bot_due && g.bot_due<=now && g.bot_due<g.deadline) {
    const at=g.bot_due, moves=JSON.parse(g.moves), chess=new Chess(g.fen);
    const ms=Date.parse(at)-Date.parse(g.updated_at);
    g[clock(g)]-=ms;
    g.bot_due=null;
    play(g,chess,moves,botMove(chess,g.bot_id),ms);
    g.moves=JSON.stringify(moves);
    if (g.state==='active') {
      g.updated_at=at;
      g.deadline=iso(Date.parse(at)+g[clock(g)]);
    }
  } else if (!due(g)) return g;
  if (due(g)) timeout(g);
  try {
    await db.tx(async tx=>{
      await save(tx,g);
      if (g.black_id && g.state==='finished') await checkTiming(tx,g,JSON.parse(g.moves));
    });
  } catch(err) { if(err.status===409) return get(db,g.id); throw err; }
  ctx.fair?.kick();
  notify(hub,g);
  return g;
}
export async function expireGames(ctx, uid = null) {
  const args=[nowIso(),nowIso()];
  const filter=uid?' AND (g.white_id=? OR g.black_id=?)':'';
  if (uid) args.push(uid,uid);
  const rows=await ctx.db.all(lookup+` WHERE (g.deadline<=? OR g.bot_due<=?) ${filter} ORDER BY g.deadline LIMIT 60`,args);
  for (const g of rows) await advance(ctx,g);
}
export async function lobby(ctx, uid) {
  const { db } = ctx;
  await expireGames(ctx, uid);
  const g = await active(db, uid);
  const daily=await db.all(lookup+` WHERE (g.white_id=? OR g.black_id=?) AND g.state='active' AND g.pace LIKE '%d'
    ORDER BY g.deadline`,[uid,uid]);
  const recent = await db.all(lookup + ` WHERE (g.white_id=? OR g.black_id=?) AND g.state='finished'
    AND g.result <> '*' ORDER BY g.updated_at DESC LIMIT 20`, [uid, uid]);
  const receipts=await checkStatuses(db,uid,recent.filter(r=>r.rated && r.black_id).map(r=>r.id));
  const {chess_region}=await db.get('SELECT chess_region FROM users WHERE id=?',[uid]);
  return { region:chess_region, adam:(await controls(db)).policy, current:g && position(g,uid), ratings:await standings(db,uid), pools,
    daily:daily.map(d=>({...summary(d,uid),mine:turn(d)===side(d,uid),deadline:d.deadline})), recent:recent.map(r=>({...summary(r,uid),fairStatus:receipts.get(r.id)})), until: await restriction(db, uid) };
}
export async function readGame(ctx, uid, id) {
  let g = await get(ctx.db, id);
  if (!g || !side(g, uid)) throw missing();
  g = await advance(ctx,g);
  if (!g) throw missing();
  const data=position(g,uid);
  if(g.state==='finished' && g.rated && g.black_id && g.result!=='*') {
    data.fairStatus=(await checkStatuses(ctx.db,uid,[id])).get(id);
  }
  return data;
}

export async function startGame(ctx, user, { mode, code, bot = 'pip', coach = null, color = 'w', pace='10+0', rated=false }) {
  const { db, hub } = ctx, uid = user.id;
  if(mode==='join' || mode==='bot') pace='10+0';
  const setting=control(pace);
  if(typeof rated!=='boolean' || (rated && mode!=='quick')) throw bad('Проверьте параметры рейтинга.');
  if (!['bot', 'quick', 'room', 'join'].includes(mode)) throw bad('Выберите режим игры.');
  if (mode === 'join' && (typeof code !== 'string' || !/^[0-9a-f]{10}$/i.test(code))) throw bad('Проверьте код комнаты.');
  if (mode === 'bot' && (!bots.includes(bot) || (coach !== null && !coaches.includes(coach)) || !['w','b','random'].includes(color)))
    throw bad('Проверьте параметры тренировки.');
  if (mode !== 'bot' && coach !== null) throw bad('Тренер доступен только в партии с ботом.');
  await expireGames(ctx, uid);
  let game;
  try {
    game = await db.tx(async tx => {
      // Serialize the queue lookup + insert on PostgreSQL. SQLite already serializes writes.
      if (mode !== 'bot' && db.kind === 'pg') await tx.get('SELECT pg_advisory_xact_lock(817241, 1)');
      if (await active(tx, uid)) throw new HttpError(409, 'Сначала завершите текущую партию.');
      if (mode !== 'bot' && await restriction(tx, uid)) throw new HttpError(403, 'Сетевые партии временно недоступны.');
      const checkDaily = async () => {
        const {n}=await tx.get(`SELECT COUNT(*) AS n FROM chess_games WHERE state='active' AND pace LIKE '%d'
          AND (white_id=? OR black_id=?)`,[uid,uid]);
        if (Number(n)>=5) throw bad('Уже идёт пять ежедневных партий.');
      };
      if (setting.pool==='daily') await checkDaily();
      if (mode === 'quick' || mode === 'join') {
        const match = mode === 'join' ? 'g.room = ?' : "g.mode = 'quick' AND g.pace=? AND g.rated=?";
        const own=mode==='quick' && rated ? (await standings(tx,uid))[setting.pool].elo : START_RATING;
        const order=rated?`ABS(COALESCE((SELECT elo FROM chess_ratings cr WHERE cr.user_id=g.white_id AND cr.pool=?),${START_RATING})-?),`:'';
        const g = await tx.get(lookup + ` WHERE g.state='waiting' AND g.deadline > ? AND ${match}
          AND g.white_id <> ? AND w.status='active'
          AND NOT EXISTS (SELECT 1 FROM blocks WHERE (blocker_id=g.white_id AND blocked_id=?) OR (blocked_id=g.white_id AND blocker_id=?))
          ORDER BY ${order} g.updated_at LIMIT 1`, [nowIso(), ...(mode === 'join' ? [code.toUpperCase()] : [pace,Number(rated)]), uid, uid, uid,
            ...(rated?[setting.pool,own]:[])]);
        if (g) {
          const daily=control(g.pace).pool==='daily';
          if (daily && mode==='join') await checkDaily();
          if (await restriction(tx,g.white_id)) throw conflict();
          Object.assign(g, { black_id: uid, black_name: user.username, br:(await tx.get('SELECT chess_region FROM users WHERE id=?',[uid])).chess_region, state: 'active', room: null,
            updated_at: nowIso(), deadline: iso(Date.now() + g.white_ms) });
          await save(tx, g);
          if (daily) await tx.run('DELETE FROM chess_seats WHERE game_id=?',[g.id]);
          else await tx.run('INSERT INTO chess_seats(user_id,game_id) VALUES (?,?)', [uid, g.id]);
          return g;
        }
        if (mode === 'join') throw new HttpError(404, 'Комната недоступна. Проверьте код.');
      }
      const id = randomUUID(), solo = mode === 'bot';
      const human = color === 'random' ? (Math.random() < 0.5 ? 'b' : 'w') : color;
      const chess = new Chess();
      const now = Date.now();
      await tx.run(`INSERT INTO chess_games(id, mode, room, white_id, state, fen, updated_at, deadline,
        bot_id, coach_id, human_side, pace, rated, white_ms, black_ms, bot_due) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, mode, mode === 'room' ? randomBytes(5).toString('hex').toUpperCase() : null,
          uid, solo ? 'active' : 'waiting', chess.fen(), iso(now), iso(now + (solo ? 600000 : 180000)),
          solo ? bot : null, coach, solo ? human : null, pace, Number(rated), setting.ms, setting.ms,
          solo && human==='b' ? iso(now+think(bot,setting.ms)) : null]);
      await tx.run('INSERT INTO chess_seats(user_id,game_id) VALUES (?,?)', [uid, id]);
      return get(tx, id);
    });
  } catch (e) { if (isUniqueViolation(e)) throw conflict(); throw e; }
  notify(hub, game);
  return position(game, uid);
}

export async function getHint(ctx, uid, id, version) {
  const g = await get(ctx.db,id);
  if (!g || !side(g,uid)) throw missing();
  if (g.mode !== 'bot' || !g.coach_id) throw new HttpError(403, 'Тренер доступен только в партии с ботом.');
  if (due(g) || g.state !== 'active' || version !== g.version || turn(g) !== side(g,uid)) throw conflict();
  return { version, ...guidance(new Chess(g.fen),g.coach_id) };
}
const repKey = fen => fen.split(' ').slice(0, 4).join(' ');
const initial = repKey(new Chess().fen());
function play(g, chess, moves, move, ms) {
  const m = chess.move(move);
  g.fen = chess.fen();
  moves.push({ lan: m.lan, san: m.san, fen: g.fen, ms, gain:gain(m) });
  if (chess.isCheckmate()) return finish(g, 'mate', wins(m.color));
  if (chess.isStalemate()) return finish(g, 'stalemate', '1/2-1/2');
  if (chess.isInsufficientMaterial()) return finish(g, 'material', '1/2-1/2');
  if (chess.isDrawByFiftyMoves()) return finish(g, 'fifty', '1/2-1/2');
  const key = repKey(g.fen);
  if (moves.filter(p => repKey(p.fen) === key).length + Number(key === initial) >= 3)
    return finish(g, 'repeat', '1/2-1/2');
  if (moves.length >= 600) finish(g, 'limit', '1/2-1/2');
}

// Only verified participants can submit a report. One case per game and player, even if sources overlap.
async function flag(tx, g, player, signal, report = null) {
  if(!report && !permitsReports(await controls(tx))) return;
  if(!g.rated || report) await trackCase(tx,g);
  await tx.run(`INSERT INTO chess_cases (game_id, player_id, signal, report, created_at) VALUES (?,?,?,?,?)
    ON CONFLICT(game_id, player_id) DO UPDATE SET
    signal=COALESCE(chess_cases.signal, excluded.signal), report=COALESCE(chess_cases.report, excluded.report)`,
    [g.id, player, signal, report, nowIso()]);
}
export async function reportPlayer(db, uid, id, reason) {
  if (!['assistance', 'stalling', 'other'].includes(reason)) throw bad('Укажите причину.');
  await db.tx(async tx => {
    const g = await get(tx, id);
    if (!g || !g.black_id || !side(g, uid)) throw missing();
    await flag(tx, g, uid === g.white_id ? g.black_id : g.white_id, null, reason);
  });
}

// A weak signal only. Exclude openings, short games and time trouble. Never auto-sanction.
export function regularTiming(moves, white) {
  const times = moves.filter((_, i) => i >= 8 && i % 2 === (white ? 0 : 1)).map(m => m.ms);
  if (times.length < 12) return false;
  const median = [...times].sort((a,b) => a-b)[Math.floor(times.length / 2)];
  return median >= 1500 && times.filter(ms => Math.abs(ms - median) <= 120).length >= times.length * 0.9;
}
async function checkTiming(tx, g, moves) {
  if (!g.black_id || control(g.pace).pool==='daily') return;
  for (const uid of seats(g)) {
    if (!regularTiming(moves, g.white_id === uid)) continue;
    const other = await tx.all(`SELECT moves, white_id FROM chess_games WHERE state='finished' AND black_id IS NOT NULL AND pace NOT LIKE '%d'
      AND (white_id=? OR black_id=?) AND id<>? ORDER BY updated_at DESC LIMIT 5`, [uid, uid, g.id]);
    if (other.some(o => regularTiming(JSON.parse(o.moves), o.white_id === uid))) await flag(tx, g, uid, 'timing');
  }
}
export async function gameAction(ctx, uid, id, action, body) {
  const {db,hub}=ctx;
  if(action==='resign') await expireGames(ctx,uid);
  const game = await db.tx(async tx => {
    const g = await get(tx, id);
    if (!g || !side(g, uid)) throw missing();
    if(g.hold_until>nowIso()) throw new HttpError(409,'Адам Протект: партия на паузе.');
    if (g.state === 'finished' || g.version !== body.version) throw conflict();
    const moves = JSON.parse(g.moves);
    if (due(g)) timeout(g);
    else if (action === 'cancel' && g.state === 'waiting') finish(g, 'cancel');
    else if (g.state !== 'active') throw conflict();
    else if (action === 'resign') finish(g, 'resign', wins(side(g, uid) === 'w' ? 'b' : 'w'));
    else if (action === 'draw') {
      if (!g.black_id || g.draw_by===uid || moves.length<2) throw conflict();
      if (g.draw_by) finish(g,'agreement','1/2-1/2');
      else {
        if (side(g,uid)!==turn(g)) throw conflict();
        g.draw_by=uid;
      }
    }
    else if (action === 'echo') {
      if (g.mode !== 'bot' || !g.coach_id) throw new HttpError(403, 'Тренер доступен только в партии с ботом.');
      if (g.bot_due || moves.length < 2 || turn(g) !== side(g,uid)) throw conflict();
      // No time refund. Keep one fork, including its reply, to compare after the retry.
      const pair = moves.splice(-2);
      g.echo = JSON.stringify({ ...pairSummary(pair), ply:moves.length });
      g.moves = JSON.stringify(moves);
      g.fen = moves.at(-1)?.fen || new Chess().fen();
      g[clock(g)] = Math.max(0, Date.parse(g.deadline) - Date.now());
      g.updated_at = nowIso();
      if (!g[clock(g)]) timeout(g);
    }
    else if (action === 'move') {
      if (side(g, uid) !== turn(g)) throw conflict();
      if (g.black_id && !g.rated && await isBlockedEither(tx, g.white_id, g.black_id)) finish(g, 'cancel');
      else {
        const chess = new Chess(g.fen);
        const move = typeof body.move === 'string' && body.move.length <= 5
          && chess.moves({ verbose: true }).find(m => m.lan === body.move);
        if (!move || Object.keys(body).some(k => k !== 'move' && k !== 'version')) {
          if (g.black_id) {
            const col = uid === g.white_id ? 'white_invalid' : 'black_invalid';
            const row = await tx.get(`UPDATE chess_games SET ${col}=${col}+1 WHERE id=? AND version=? RETURNING ${col} AS n`, [id, g.version]);
            if (row?.n === 3) await flag(tx, g, uid, 'illegal');
          }
          return null; // commit the counter, never commit an illegal position
        }
        const received = Date.now();
        const spent = Math.max(0, received - Date.parse(g.updated_at));
        g[clock(g)] = Math.max(0, g[clock(g)] - spent);
        if (g[clock(g)] === 0) timeout(g);
        else {
          if(g.draw_by && g.draw_by!==uid) g.draw_by=null;
          const setting=control(g.pace);
          g[clock(g)]=setting.pool==='daily'?setting.ms:g[clock(g)]+setting.inc;
          play(g, chess, moves, move, spent);
          if(g.rated && setting.pool!=='daily') moves.at(-1).at=iso(received);
          if(g.rated && setting.pool!=='daily' && moves.length>=11){
            const report=await focusReport(tx,g.id,uid,g.white_id===uid,moves.length);
            const repeated=report.events.filter(e=>e.kind==='hidden' && e.ms>=2000).length;
            if(repeated>=3 && repeated*2>=report.turns) await flag(tx,g,uid,'focus');
          }
          if (g.echo && moves.length > JSON.parse(g.echo).ply + 2) g.echo = null;
          g.moves = JSON.stringify(moves);
          if (g.state === 'active') {
            g.updated_at = nowIso();
            g.deadline = iso(Date.parse(g.updated_at) + g[clock(g)]);
            if(g.mode==='bot') g.bot_due=iso(Date.parse(g.updated_at)+think(g.bot_id,g[clock(g)]));
          }
        }
      }
    } else throw bad('Неизвестное действие.');
    await save(tx, g);
    if (g.state === 'finished') await checkTiming(tx, g, moves);
    return g;
  });
  if (!game) throw bad('Недопустимый ход.');
  if(game.black_id && (game.state==='finished' || (game.rated && JSON.parse(game.moves).length>=14))) ctx.fair?.kick();
  notify(hub, game);
  return position(game, uid);
}

export async function endRestrictedGame(tx, uid) {
  const games=await tx.all(lookup+` WHERE g.state<>'finished' AND g.mode<>'bot' AND (g.white_id=? OR g.black_id=?) ORDER BY g.id`,[uid,uid]);
  for(const g of games) { finish(g,'cancel'); await save(tx,g); }
  return games;
}
export { notify as notifyPlayers };
