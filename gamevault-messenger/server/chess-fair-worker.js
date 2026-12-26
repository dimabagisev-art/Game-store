import { state } from './control.js';
import { evaluateRisk, holdGame } from './adam.js';
import { randomUUID } from 'node:crypto';
import { nowIso } from './util.js';
import { control } from './chess-league.js';
import { assess, history } from './chess-fair-profile.js';
import { scanMoves } from './chess-fair-scan.js';

const later=ms=>new Date(Date.now()+ms).toISOString();

// One durable slot per game. A new request supersedes older unread snapshots.
// Capture ratings before a game changes them. No engine work in a move transaction.
export async function trackGame(tx,g) {
  if(!g.black_id) return;
  if((await state(tx)).policy==='off'){
    await tx.run('DELETE FROM chess_fair_jobs WHERE game_id=?',[g.id]);
    return;
  }
  if(g.state==='finished' && g.result==='*') {
    await tx.run('DELETE FROM chess_fair_jobs WHERE game_id=?',[g.id]);
    await tx.run('DELETE FROM chess_fair_reports WHERE game_id=?',[g.id]);
    return;
  }
  const count=JSON.parse(g.moves).length;
  if(g.rated && (!count || !(await tx.get('SELECT 1 FROM chess_fair_jobs WHERE game_id=?',[g.id])))) {
    const pool=control(g.pace).pool;
    await tx.run(`INSERT INTO chess_fair_jobs(game_id,started,white_elo,black_elo,next_at)
      VALUES(?,?,COALESCE((SELECT elo FROM chess_ratings WHERE user_id=? AND pool=?),1200),
        COALESCE((SELECT elo FROM chess_ratings WHERE user_id=? AND pool=?),1200),?)
      ON CONFLICT(game_id) DO NOTHING`,[g.id,g.updated_at,g.white_id,pool,g.black_id,pool,nowIso()]);
  }
  if(g.state==='finished' || (g.rated && count>=14)) {
    // Check every full turn, and every half turn while either side is watched.
    const watched=g.state==='active' && count%2===1
      ? ' AND EXISTS (SELECT 1 FROM chess_fair_reports WHERE game_id=chess_fair_jobs.game_id AND watched=1)' : '';
    await tx.run(`UPDATE chess_fair_jobs SET requested=requested+1,next_at=?,failures=0
      WHERE game_id=?${watched}`,[nowIso(),g.id]);
  }
}

// Unrated friend games are only investigated when a review case exists.
// Neither these games nor bots enter the reference population.
export async function trackCase(tx,g) {
  if((await state(tx)).policy==='off') return;
  if(!g.black_id || (g.state==='finished' && g.result==='*')) return;
  await tx.run(`INSERT INTO chess_fair_jobs(game_id,started,requested,next_at)
    VALUES(?,?,1,?) ON CONFLICT(game_id) DO UPDATE SET requested=chess_fair_jobs.requested+1,
    next_at=excluded.next_at,failures=0`,[g.id,g.updated_at,nowIso()]);
}

async function claim(db) {
  const time=nowIso(), token=randomUUID();
  const ready='requested>completed AND next_at<=? AND (lease_until IS NULL OR lease_until<=?)';
  return db.get(`UPDATE chess_fair_jobs SET lease=?,lease_until=?
    WHERE game_id=(SELECT game_id FROM chess_fair_jobs WHERE ${ready}
      ORDER BY next_at,game_id LIMIT 1) AND ${ready} RETURNING *`,
    [token,later(180000),time,time,time,time]);
}

// Retain the first observation and referral, even if the second search
// disagrees. They explain the case but never add to the next score.
function checkpoint(r) {
  return {total:r.details.total,n:r.summary.n,hits:r.summary.hits,priority:r.priority,
    signals:r.details.signals.map(s=>s.id)};
}
function remember(report,old) {
  const details=report.details;
  const log=old?.details?.log || {};
  if(!details.finished && report.watched && !log.watch) log.watch=checkpoint(report);
  if(report.alert && !log.alert) log.alert=checkpoint(report);
  if(details.deep && old?.details?.finished && !old.details.deep && !log.final) log.final=checkpoint(old);
  details.log=log;
}

async function inspect(db,job,scan) {
  const game=await db.get('SELECT * FROM chess_games WHERE id=?',[job.game_id]);
  if(!game || !game.black_id) return;
  const settings=await state(db);
  const moves=JSON.parse(game.moves), pool=control(game.pace).pool;
  const finished=game.state==='finished';
  const ratings=game.rating_result?JSON.parse(game.rating_result):{};
  const {rows,cache}=await scan({moves,pace:game.pace,finished,cache:job.samples?JSON.parse(job.samples):{},
    recheck:!!job.recheck_at});
  const events=await db.all('SELECT * FROM chess_attention WHERE game_id=?',[game.id]);
  const reports=[];
  for(const white of [true,false]) {
    const uid=white?game.white_id:game.black_id, opponent=white?game.black_id:game.white_id;
    const elo=(white?job.white_elo:job.black_elo)??ratings[white?'w':'b']?.before??null;
    const context=game.rated?await history(db,{id:game.id,uid,opponent,pool,elo,started:job.started}):{};
    const attention=events.filter(e=>e.player_id===uid && e.returned_at).map(e=>({
      ply:e.ply,kind:e.kind,ms:Date.parse(e.returned_at)-Date.parse(e.left_at),returnedAt:e.returned_at,
    }));
    const result=assess({moves,rows,white,elo,pool,pace:game.pace,finished,events:attention,...context});
    const exits=events.filter(e=>e.player_id===uid && e.fullscreen_exit).length;
    result.alert=evaluateRisk(result,settings,exits) && !!game.rated;
    reports.push({...result,uid,elo});
  }

  // If a newer turn has arrived, release only the claimed revision. The new
  // request stays queued. Never publish stale live findings over a final game.
  return db.tx(async tx=>{
    const current=await state(tx);
    if(current.mode!=='open' || current.policy==='off' || current.revision!==settings.revision) {
      await tx.run('UPDATE chess_fair_jobs SET lease=NULL,lease_until=NULL WHERE game_id=? AND lease=?',[game.id,job.lease]);
      return;
    }
    const updated=await tx.run(`UPDATE chess_fair_jobs SET completed=?,samples=?,lease=NULL,lease_until=NULL,failures=0
       WHERE game_id=? AND lease=?`,[job.requested,cache?JSON.stringify(cache):null,game.id,job.lease]);
    if(!updated.changes) return;
    const latest=await tx.get('SELECT state,version FROM chess_games WHERE id=?',[game.id]);
    if(!latest || latest.state!==game.state) return;
    const earlier=await tx.all('SELECT player_id,summary,details,priority FROM chess_fair_reports WHERE game_id=?',[game.id]);
    for(const r of reports) {
      r.details.deep=!!job.recheck_at;
      r.details.alert=r.alert;
      const prior=earlier.find(x=>x.player_id===r.uid);
      remember(r,prior && {summary:JSON.parse(prior.summary),details:JSON.parse(prior.details),priority:prior.priority});
      await tx.run(`INSERT INTO chess_fair_reports(game_id,player_id,pool,elo,finished,watched,priority,
         checked_at,ended_at,summary,details) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(game_id,player_id) DO UPDATE SET finished=excluded.finished,watched=excluded.watched,
         priority=excluded.priority,checked_at=excluded.checked_at,ended_at=excluded.ended_at,
         summary=excluded.summary,details=excluded.details`,
        [game.id,r.uid,pool,r.elo,Number(finished),Number(r.watched),r.priority,nowIso(),
          finished?game.updated_at:null,JSON.stringify(r.summary),JSON.stringify(r.details)]);
      if(r.alert) {
        await tx.run(`INSERT INTO chess_cases(game_id,player_id,signal,created_at)
          VALUES(?,?,'fair',?) ON CONFLICT(game_id,player_id) DO UPDATE
          SET signal=COALESCE(chess_cases.signal,excluded.signal) WHERE chess_cases.status='open'`,
          [game.id,r.uid,nowIso()]);
      }
    }
    if(await holdGame(tx,game,reports)) return game;
  });
}

export function createFairWorker(db,scan=scanMoves,hub) {
  let running=false, timer, active=null, due=Infinity, requested=false;
  async function take() {
    const s=await state(db);
    if(s.mode!=='open' || s.policy==='off') return false;
    const job=await claim(db);
    if(!job) return false;
    try {
      const held=await inspect(db,job,scan);
      if(held) hub?.emit([held.white_id,held.black_id],{t:'chess',id:held.id,version:held.version+1,state:'active'});
    }
    catch(err) {
      await db.run(`UPDATE chess_fair_jobs SET lease=NULL,lease_until=NULL,failures=failures+1,
        next_at=? WHERE game_id=? AND lease=?`,
        [later(Math.min(1800000,10000*2**Math.min(job.failures,8))),job.game_id,job.lease]);
      throw err;
    }
    return true;
  }
  function schedule(delay) {
    if(!running || Date.now()+delay>=due) return;
    due=Date.now()+delay;
    clearTimeout(timer);
    timer=setTimeout(run,delay);
    timer.unref?.();
  }
  async function run() {
    due=Infinity;
    if(!running || active) return;
    requested=false;
    let wait=30000;
    try {
      active=take();
      if(await active) wait=300;
    } catch { console.error('[fair-play] processing failed, retry scheduled'); wait=5000; }
    finally { active=null; schedule(requested?300:wait); }
  }
  return {
    start(){ running=true; schedule(500); },
    kick(){ if(active) requested=true; else schedule(80); },
    async stop(){ running=false; due=Infinity; clearTimeout(timer); if(active) await active.catch(()=>{}); },
    take,
  };
}
