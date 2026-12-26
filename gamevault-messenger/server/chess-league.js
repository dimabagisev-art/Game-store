import { HttpError, bad, nowIso } from './util.js';
import { START_RATING, START_RD, MIN_RATING, inflate, settle, update, isProvisional, startFor } from './glicko.js';

export const pools = {
  bullet:['1+0','1+1','2+1'], blitz:['3+0','3+2','5+0'],
  rapid:['10+0','10+5','15+10'], daily:['1d','3d','7d'],
};
export function control(pace) {
  const pool = Object.keys(pools).find(k=>pools[k].includes(pace));
  if (!pool) throw bad('Выберите контроль времени.');
  const [start,increment=0] = pace.split('+');
  return { pool, ms:pool==='daily' ? parseInt(start)*86400000 : Number(start)*60000, inc:Number(increment)*1000 };
}

const DAY = 86400000;
const PUZZLE_RD = 50; // задачи — «соперник» с фиксированной сложностью и почти известным рейтингом
const empty = () => ({ rating:START_RATING, rd:START_RD, games:0, wins:0, losses:0, draws:0, peak:null, last:null });
const shape = (r) => ({ elo:Math.round(r.rating), rd:Math.round(r.rd), provisional:isProvisional(r.rd), peak:r.peak, wins:r.wins, losses:r.losses, draws:r.draws });

async function load(db,uid) {
  const records = Object.fromEntries([...Object.keys(pools),'puzzle'].map(k=>[k,empty()]));
  for(const row of await db.all('SELECT pool,elo,rating,rd,last_game_at,peak,wins,losses,draws FROM chess_ratings WHERE user_id=?',[uid])) {
    const games=row.wins+row.losses+row.draws;
    records[row.pool]={ rating:row.rating ?? row.elo, rd:row.rd, games, wins:row.wins, losses:row.losses, draws:row.draws, peak:row.peak ?? row.elo, last:row.last_game_at };
  }
  return records;
}
/** Рейтинги для показа. RD растёт при простое; для контроля, где ещё не играли, показываем стартовое значение (как будет в первой партии). */
export async function standings(db, uid) {
  const records = await load(db,uid), out = {};
  for(const [pool,r] of Object.entries(records)) {
    if(r.games===0 && r.last==null) { const s=pool==='puzzle'?{rating:START_RATING,rd:START_RD}:startFor(pool,records); out[pool]=shape({...r,rating:s.rating,rd:s.rd}); continue; }
    out[pool]=shape({...r,rd:inflate(r.rd,r.last?(Date.now()-Date.parse(r.last))/DAY:0)});
  }
  return out;
}
/** Старый вызов (используется тестами и внешним кодом): изменение рейтинга по формуле Glicko против известного соперника. */
export function ratingDelta(a,b,score,rdA=START_RD,rdB=PUZZLE_RD) {
  const next=update({rating:a,rd:rdA},[{rating:b,rd:rdB,score}]);
  return Math.max(MIN_RATING,Math.round(next.rating))-a;
}
async function lock(tx,uid,pool) {
  // Пустое обновление блокирует профиль, пока партия и оба рейтинга не записаны.
  const records=await load(tx,uid);
  const start=pool==='puzzle'?{rating:START_RATING,rd:START_RD}:startFor(pool,records);
  await tx.run(`INSERT INTO chess_ratings (user_id,pool,elo,rating,rd,peak) VALUES (?,?,?,?,?,?)
    ON CONFLICT(user_id,pool) DO UPDATE SET elo=chess_ratings.elo`,[uid,pool,start.rating,start.rating,start.rd,start.rating]);
  const row=await tx.get('SELECT elo,rating,rd,last_game_at FROM chess_ratings WHERE user_id=? AND pool=?',[uid,pool]);
  const rating=row.rating ?? row.elo;
  return { rating, rd:inflate(row.rd,row.last_game_at?(Date.now()-Date.parse(row.last_game_at))/DAY:0) };
}
async function apply(tx,id,pool,score,next) {
  const elo=Math.round(next.rating);
  await tx.run(`UPDATE chess_ratings SET elo=?,rating=?,rd=?,last_game_at=?,
     peak=CASE WHEN peak IS NULL OR peak<? THEN ? ELSE peak END,
     wins=wins+?,losses=losses+?,draws=draws+? WHERE user_id=? AND pool=?`,
    [elo,next.rating,next.rd,nowIso(),elo,elo,Number(score===1),Number(score===0),Number(score===0.5),id,pool]);
}
// Как на chess.com: ежедневная партия, закончившаяся сдачей или просрочкой до седьмого полухода, не меняет рейтинг.
function tooShort(g,plies) {
  if(control(g.pace).pool!=='daily') return plies<2;
  return plies<7 && ['resign','time'].includes(g.reason);
}
export async function settleRatings(tx,g) {
  if (!g.rated || g.mode!=='quick' || !g.black_id || g.rating_result || g.result==='*') return;
  const plies=JSON.parse(g.moves).length;
  if (tooShort(g,plies)) return;
  const pool=control(g.pace).pool;
  const ratings={};
  for(const id of [g.white_id,g.black_id].sort((a,b)=>a-b)) ratings[id]=await lock(tx,id,pool);
  const w=ratings[g.white_id], b=ratings[g.black_id];
  const score=g.result==='1-0'?1:g.result==='0-1'?0:0.5;
  const [nw,nb]=settle(w,b,score);
  await apply(tx,g.white_id,pool,score,nw);
  await apply(tx,g.black_id,pool,1-score,nb);
  const out=(before,next)=>({before:Math.round(before.rating),change:Math.round(next.rating)-Math.round(before.rating),rd:Math.round(next.rd),provisional:isProvisional(next.rd)});
  g.rating_result=JSON.stringify({w:out(w,nw),b:out(b,nb)});
  await tx.run('UPDATE chess_games SET rating_result=? WHERE id=?',[g.rating_result,g.id]);
}
export async function ratePuzzle(tx,uid,difficulty,correct) {
  const me=await lock(tx,uid,'puzzle');
  const score=Number(correct);
  const next=update(me,[{rating:difficulty,rd:PUZZLE_RD,score}]);
  next.rating=Math.max(MIN_RATING,next.rating);
  await apply(tx,uid,'puzzle',score,next);
  return Math.round(next.rating)-Math.round(me.rating);
}

// A browser cannot identify another app. Accept only one bounded signal per turn.
// Use server receipt times, never user-provided durations or application names.
import { state as controls } from './control.js';
export async function attention(db,uid,id,payload) {
  const {kind,ply}=payload;
  if (!['blur','hidden','back','fullscreen'].includes(kind) || !Number.isInteger(ply) ||
    Object.keys(payload).some(k=>k!=='kind' && k!=='ply')) throw bad('Неверные данные события.');
  return db.tx(async tx=>{
    if((await controls(tx)).policy==='off') return {ok:false};
    const g=await tx.get('SELECT white_id,black_id,state,rated,moves,pace,deadline,hold_until FROM chess_games WHERE id=?',[id]);
    if(!g || ![g.white_id,g.black_id].includes(uid)) throw new HttpError(404,'Партия не найдена.');
    if(!g.rated || g.state!=='active' || g.deadline<=nowIso() || control(g.pace).pool==='daily') return {ok:false};
    const moves=JSON.parse(g.moves);
    if(moves.length!==ply || g.hold_until>nowIso()) return {ok:false};
    if(kind==='fullscreen') {
      await tx.run(`INSERT INTO chess_attention(game_id,player_id,ply,kind,left_at,fullscreen_exit) VALUES(?,?,?,'fullscreen',?,1)
        ON CONFLICT(game_id,player_id,ply) DO UPDATE SET fullscreen_exit=1`,[id,uid,ply,nowIso()]);
      return {ok:true};
    }
    if ( (ply%2===0?g.white_id:g.black_id)!==uid) return {ok:false};
    if(kind==='back') {
      await tx.run(`UPDATE chess_attention SET returned_at=? WHERE game_id=? AND player_id=? AND ply=?
        AND returned_at IS NULL AND kind<>'fullscreen'`,[nowIso(),id,uid,ply]);
    } else {
      await tx.run(`INSERT INTO chess_attention(game_id,player_id,ply,kind,left_at) VALUES(?,?,?,?,?)
        ON CONFLICT(game_id,player_id,ply) DO UPDATE SET kind=excluded.kind,
          left_at=CASE WHEN chess_attention.kind='fullscreen' THEN excluded.left_at ELSE chess_attention.left_at END
        WHERE chess_attention.kind='fullscreen' OR (excluded.kind='hidden' AND chess_attention.kind='blur' AND chess_attention.returned_at IS NULL)`,
        [id,uid,ply,kind,nowIso()]);
    }
    return {ok:true};
  });
}
export async function focusReport(tx,id,uid,white,plies) {
  const rows=await tx.all(`SELECT ply,kind,left_at,returned_at,fullscreen_exit FROM chess_attention
    WHERE game_id=? AND player_id=? ORDER BY ply`,[id,uid]);
  const turns=white ? Math.ceil(plies/2) : Math.floor(plies/2);
  const events=rows.map(r=>({ply:r.ply,kind:r.kind,...(r.fullscreen_exit?{fullscreen:true}:{}),
    ms:r.returned_at ? Math.max(0,Date.parse(r.returned_at)-Date.parse(r.left_at)):null}));
  const hidden=events.filter(e=>e.kind==='hidden' && e.ply<plies).length;
  return {turns,hidden,events,share:turns ? Math.round(hidden*100/turns) : null};
}

// Give the reviewer context, not a verdict. Compare the same time control only,
// skip the opening and avoid interpreting a single short game as a baseline.
export async function paceHistory(db,uid,g) {
  if (!g.rated || control(g.pace).pool==='daily') return null;
  const previous=await db.all(`SELECT moves,white_id FROM chess_games
    WHERE state='finished' AND rated=1 AND result<>'*' AND pace=? AND id<>? AND updated_at<?
      AND (white_id=? OR black_id=?) ORDER BY updated_at DESC LIMIT 8`,[g.pace,g.id,g.updated_at,uid,uid]);
  const times=game=>JSON.parse(game.moves).filter((m,i)=>i>=8 && (i%2===0)===(game.white_id===uid)).map(m=>m.ms);
  const current=times(g), samples=previous.map(times).filter(a=>a.length>=6);
  if(samples.length<3 || current.length<6) return null;
  const median=arr=>{
    const ordered=arr.slice().sort((a,b)=>a-b);
    return Math.round((ordered[Math.floor((arr.length-1)/2)]+ordered[Math.floor(arr.length/2)])/2);
  };
  return {pace:g.pace,games:samples.length,normal:median(samples.map(median)),current:median(current)};
}
