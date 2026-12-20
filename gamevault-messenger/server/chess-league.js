import { HttpError, bad, nowIso } from './util.js';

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
const empty = () => ({ elo:1000, wins:0,losses:0,draws:0 });
export async function standings(db, uid) {
  const records = Object.fromEntries([...Object.keys(pools),'puzzle'].map(k=>[k,empty()]));
  for(const {pool,...data} of await db.all('SELECT pool,elo,wins,losses,draws FROM chess_ratings WHERE user_id=?',[uid])) records[pool]=data;
  return records;
}
export function ratingDelta(a,b,score,k=32) {
  const change = k*(score - 1/(1+10**((b-a)/400)));
  return Math.max(100-a, Math.min(b-100,Math.sign(change)*Math.round(Math.abs(change))));
}
async function lock(tx,uid,pool) {
  // The no-op update locks the profile until the game and both ratings commit.
  await tx.run(`INSERT INTO chess_ratings (user_id,pool) VALUES (?,?)
    ON CONFLICT(user_id,pool) DO UPDATE SET elo=chess_ratings.elo`,[uid,pool]);
  return (await tx.get('SELECT elo FROM chess_ratings WHERE user_id=? AND pool=?',[uid,pool])).elo;
}
async function apply(tx,id,pool,score,change) {
  await tx.run(`UPDATE chess_ratings SET elo=elo+?,wins=wins+?,losses=losses+?,draws=draws+?
     WHERE user_id=? AND pool=?`,[change,Number(score===1),Number(score===0),Number(score===0.5),id,pool]);
}
export async function settleRatings(tx,g) {
  if (!g.rated || g.mode!=='quick' || !g.black_id || g.rating_result || g.result==='*' || JSON.parse(g.moves).length<2) return;
  const pool=control(g.pace).pool;
  const ratings={};
  for(const id of [g.white_id,g.black_id].sort((a,b)=>a-b)) ratings[id]=await lock(tx,id,pool);
  const w=ratings[g.white_id], b=ratings[g.black_id];
  const score=g.result==='1-0'?1:g.result==='0-1'?0:0.5;
  const delta=ratingDelta(w,b,score);
  await apply(tx,g.white_id,pool,score,delta);
  await apply(tx,g.black_id,pool,1-score,-delta);
  g.rating_result=JSON.stringify({w:{before:w,change:delta},b:{before:b,change:-delta}});
  await tx.run('UPDATE chess_games SET rating_result=? WHERE id=?',[g.rating_result,g.id]);
}
export async function ratePuzzle(tx,uid,difficulty,correct) {
  const elo=await lock(tx,uid,'puzzle');
  const score=Number(correct), delta=ratingDelta(elo,difficulty,score,24);
  await apply(tx,uid,'puzzle',score,delta);
  return delta;
}

// A browser cannot identify another app. Accept only one bounded signal per turn.
// Use server receipt times, never user-provided durations or application names.
export async function attention(db,uid,id,payload) {
  const {kind,ply}=payload;
  if (!['blur','hidden','back'].includes(kind) || !Number.isInteger(ply) ||
    Object.keys(payload).some(k=>k!=='kind' && k!=='ply')) throw bad('Неверные данные события.');
  return db.tx(async tx=>{
    const g=await tx.get('SELECT white_id,black_id,state,rated,moves,pace,deadline FROM chess_games WHERE id=?',[id]);
    if(!g || ![g.white_id,g.black_id].includes(uid)) throw new HttpError(404,'Партия не найдена.');
    if(!g.rated || g.state!=='active' || g.deadline<=nowIso() || control(g.pace).pool==='daily') return {ok:false};
    const moves=JSON.parse(g.moves);
    if (moves.length!==ply || (ply%2===0?g.white_id:g.black_id)!==uid) return {ok:false};
    if(kind==='back') {
      await tx.run(`UPDATE chess_attention SET returned_at=? WHERE game_id=? AND player_id=? AND ply=?
        AND returned_at IS NULL`,[nowIso(),id,uid,ply]);
    } else {
      await tx.run(`INSERT INTO chess_attention(game_id,player_id,ply,kind,left_at) VALUES(?,?,?,?,?)
        ON CONFLICT(game_id,player_id,ply) DO UPDATE SET kind=excluded.kind
        WHERE excluded.kind='hidden' AND chess_attention.kind='blur' AND chess_attention.returned_at IS NULL`,
        [id,uid,ply,kind,nowIso()]);
    }
    return {ok:true};
  });
}
export async function focusReport(tx,id,uid,white,plies) {
  const rows=await tx.all(`SELECT ply,kind,left_at,returned_at FROM chess_attention
    WHERE game_id=? AND player_id=? ORDER BY ply`,[id,uid]);
  const turns=white ? Math.ceil(plies/2) : Math.floor(plies/2);
  const events=rows.map(r=>({ply:r.ply,kind:r.kind,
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
