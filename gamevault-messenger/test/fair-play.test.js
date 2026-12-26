import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { startServer, Client } from './helpers.js';
import { assess, history, reference } from '../server/chess-fair-profile.js';
import { createFairWorker } from '../server/chess-fair-worker.js';
import { samplePlies, scanMoves } from '../server/chess-fair-scan.js';

const san='e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 Nbd2 Bb7 Bc2 Re8 Nf1 Bf8 Ng3 g6';
const line=()=>{
  const game=new Chess();
  return san.split(' ').map(s=>{
    const m=game.move(s);
    return {lan:m.lan,fen:m.after,san:m.san,ms:3100};
  });
};
const weak=()=>({n:10,hits:2,close:3,loss:140,critical:5,criticalHits:1,tempo:6200,pace:'3+2'});
const prior=Array.from({length:4},weak);
function record(i,hit=true) {
  return {ply:8+i*2,hit,loss:hit?0:160,critical:true,confirmed:hit};
}
function sample(n,extra={}) {
  const moves=Array.from({length:8+2*n},(_,i)=>({ms:2200+(i*951)%3400}));
  const rows=Array.from({length:n},(_,i)=>record(i));
  return {moves,rows,white:true,elo:200,pace:'3+2',pool:'blitz',finished:true,...extra};
}

test('three strong decisions by a low rated player only start observation',()=>{
  const r=assess(sample(3,{finished:false}));
  assert.equal(r.watched,true);
  assert.equal(r.priority,null);
  assert.equal(r.alert,false);
  assert.equal(r.details.own,null);
  assert.equal(r.details.group,null);
});
test('an excellent streak alone, even at 200 Elo, does not open a case',()=>{
  assert.equal(assess(sample(10)).alert,false);
  const normal=Array.from({length:5},()=>({...weak(),hits:9,criticalHits:5}));
  assert.equal(assess(sample(10,{prior:normal})).alert,false);
  assert.equal(assess(sample(10,{prior})).alert,true);
  const shaky=assess(sample(10,{prior,rows:sample(10).rows.map(r=>({...r,confirmed:false}))}));
  assert.equal(shaky.alert,false);
  assert.ok(shaky.priority<=45);
});
test('a sustained sharp change survives weak opening play without flagging easy or unconfirmed runs',()=>{
  const game=sample(18);
  game.rows=game.rows.map((_,i)=>record(i,i>=8 && i<16));
  const report=assess(game);
  assert.equal(report.details.matches,44);
  assert.equal(report.details.shift.ply,24);
  assert.equal(report.details.shift.last,38);
  assert.equal(report.alert,true);
  assert.ok(report.details.signals.some(s=>s.id==='segment'));
  assert.equal(assess({...game,rows:game.rows.map(r=>({...r,critical:false}))}).alert,false);
  assert.equal(assess({...game,rows:game.rows.map(r=>({...r,confirmed:false}))}).alert,false);
  const black={...game,white:false,rows:game.rows.map(r=>({...r,ply:r.ply+1}))};
  assert.equal(assess(black).alert,true);
  assert.equal(assess({...black,white:true}).priority,null);
  assert.equal(assess({...game,rows:game.rows.slice(0,12)}).alert,false);
});

test('the model distinguishes a mid-game shift, time rhythm and tab returns',()=>{
  const example=sample(12);
  example.rows=example.rows.map((r,i)=>record(i,i>=4));
  example.moves.forEach(m=>{ m.ms=3800; m.at='2026-12-19T10:00:04Z'; });
  example.events=example.rows.slice(5).map(r=>({kind:'hidden',ply:r.ply,ms:2500,returnedAt:'2026-12-19T10:00:03Z'}));
  const report=assess(example);
  assert.equal(report.details.shift.ply,16);
  assert.equal(report.details.afterReturn,7);
  assert.ok(report.details.signals.some(s=>s.id==='tempo'));
  assert.ok(report.details.moments.some(m=>m.shift));
  const daily=assess({...example,pool:'daily'});
  assert.equal(daily.details.afterReturn,0);
  assert.equal(daily.summary.tempo,null);
  assert.ok(!daily.details.signals.some(s=>s.id==='tempo'));
});
test('independent population requires many peers, with a cap per account',async()=>{
  const data=Array.from({length:40},(_,i)=>({player_id:20+i%10,summary:JSON.stringify(weak())}));
  const db={all:async sql=>sql.includes('r.player_id=?')?[]:data};
  const options={uid:1,opponent:2,started:new Date().toISOString(),pool:'blitz',elo:200};
  const many=await history(db,options);
  assert.equal(many.others.length,30);
  assert.equal(assess(sample(10,many)).details.group.players,10);
  data.splice(9);
  assert.deepEqual((await history(db,options)).others,[]);
  assert.equal(reference([weak(),weak()],weak()),null);
});
test('sampling is bounded, preserves both colours and includes recent moves',()=>{
  for(let n=0;n<=600;n++) {
    const plies=samplePlies(n);
    assert.equal(new Set(plies).size,Math.max(0,Math.min(96,n-8)));
    assert.ok(plies.every(i=>i>=8 && i<n));
    if(plies.length) assert.equal(plies.at(-1),n-1);
  }
});
test('real dual-line UCI search excludes the opening, time trouble and never returns suggestions',async()=>{
  const moves=line().slice(0,18);
  const first=await scanMoves({moves,pace:'3+2',finished:false});
  assert.ok(first.rows.length>=4);
  const again=await scanMoves({moves,pace:'3+2',finished:true,cache:first.cache});
  for(const row of again.rows) {
    assert.ok(row.ply>=8);
    assert.equal(typeof row.confirmed,'boolean');
    assert.ok(!('best' in row) && !('san' in row));
  }
  assert.ok(again.rows.length>=4);
  assert.equal(again.cache,null);
  moves[0].ms=moves[1].ms=59000;
  assert.deepEqual((await scanMoves({moves,pace:'1+0',finished:true})).rows,[]);
});

for(const kind of ['sqlite','pg']) test('fair-play worker and moderation ['+kind+']',async t=>{
  const server=await startServer(kind),db=server.db;
  t.after(()=>server.close());
  const a=new Client(server),b=new Client(server),admin=new Client(server);
  const uid=(await a.register('alpine')).data.user.id;
  const opponent=(await b.register('river')).data.user.id;
  await admin.login('admin@example.com','AdminPass-12345');
  await db.run("INSERT INTO chess_ratings(user_id,pool,elo) VALUES (?,'blitz',200)",[uid]);
  const start=c=>c.post('/games/start',{mode:'quick',pace:'3+2',rated:true});
  const play=async (g,moves)=>{
    for(const m of moves) {
      const ans=await (g.moves.length%2?b:a).post('/games/'+g.id+'/move',{version:g.version,move:m.lan});
      assert.equal(ans.status,200);
      g=ans.data;
    }
    return g;
  };
  // Use synthetic scores for deterministic adjudication tests. All actual
  // moves in these tests are legal and validated through the HTTP routes.
  const fake=async({moves,finished})=>({
    rows:Array.from({length:Math.floor((moves.length-8)/2)},(_,i)=>record(i)),
    cache:finished?null:{},
  });
  const worker=createFairWorker(db,fake);
  await start(a);
  let g=(await start(b)).data;
  const moves=line();
  await t.test('no early score, visibility for reviewers only, queued work coalesces',async()=>{
    g=await play(g,moves.slice(0,12));
    assert.equal(await worker.take(),false);
    const path='/games/'+g.id+'/attention';
    assert.equal((await a.post(path,{kind:'hidden',ply:12})).data.ok,true);
    await db.run('UPDATE chess_attention SET left_at=? WHERE game_id=? AND ply=12',
      [new Date(Date.now()-3500).toISOString(),g.id]);
    assert.equal((await a.post(path,{kind:'back',ply:12})).data.ok,true);
    g=await play(g,moves.slice(12,14));
    assert.equal(await worker.take(),true);
    assert.equal(await worker.take(),false);
    assert.equal((await a.get('/admin/games?scope=reports')).status,403);
    const page=(await admin.get('/admin/games?scope=watch')).data;
    assert.equal(page.items.length,1);
    const report=(await admin.get('/admin/games/reports/'+page.items[0].report_id)).data.fair;
    assert.equal(report.elo,200);
    assert.equal(report.priority,null);
    assert.equal(report.finished,false);
    assert.equal(report.afterReturn,1);
    assert.ok(report.moments.some(m=>m.returned && m.ply===12));
    assert.equal((await a.post('/games/'+g.id+'/analysis')).status,409);
    assert.ok(!('fair' in (await a.get('/games/'+g.id)).data));
    assert.equal((await admin.post('/admin/games/reports/'+report.id+'/recheck')).status,409);
  });
  await t.test('a real deadline and a failed worker survive retries without a verdict',async()=>{
    g=await play(g,moves.slice(14,16));
    const broken=createFairWorker(db,async()=>{ throw Error('stopped'); });
    await assert.rejects(broken.take(),/stopped/);
    assert.equal((await admin.get('/admin/games')).data.items.length,0);
    assert.equal(await worker.take(),false);
    await db.run("UPDATE chess_fair_jobs SET next_at='0',lease='orphan',lease_until='0'");
    assert.equal(await worker.take(),true);
  });
  await t.test('earlier comparable games inform the profile, automatic case opens only once',async()=>{
    const when=new Date(Date.now()-3600000).toISOString();
    for(let i=0;i<4;i++){
      const id='prior-'+i;
      await db.run(`INSERT INTO chess_games(id,mode,white_id,black_id,state,fen,updated_at,pace,rated,result)
        VALUES(?,'quick',?,?,'finished',?,?,'3+2',1,'0-1')`,[id,uid,opponent,g.fen,when]);
      await db.run(`INSERT INTO chess_fair_reports(game_id,player_id,pool,elo,finished,watched,priority,checked_at,ended_at,summary,details)
        VALUES(?,?,'blitz',204,1,0,0,?,?,?,'{}')`,[id,uid,when,when,JSON.stringify(weak())]);
    }
    g=await play(g,moves.slice(16));
    await worker.take();
    const list=(await admin.get('/admin/games')).data;
    assert.equal(list.items.length,1);
    const item=list.items[0];
    assert.equal(item.signal,'fair');
    const report=(await admin.get('/admin/games/'+item.id)).data.fair;
    assert.equal(report.own.games,4);
    assert.ok(report.priority>=60);
    assert.equal((await a.get('/games')).data.until,null);
    assert.equal((await b.post('/games/'+g.id+'/report',{reason:'assistance'})).status,200);
    const paused=(await a.get('/games/'+g.id)).data;
    assert.ok(paused.pause.signals.includes('personal'));
    assert.deepEqual(paused.legal,[]);
    assert.deepEqual((await b.get('/games/'+g.id)).data.pause.signals,[]);
    assert.equal((await a.post('/games/'+g.id+'/resign',{version:paused.version})).status,409);
    await db.run("UPDATE chess_games SET hold_until='2000-01-01' WHERE id=?",[g.id]);
    assert.equal((await a.post('/games/'+g.id+'/resign',{version:paused.version})).status,200);
    await worker.take();
    const final=(await admin.get('/admin/games/'+item.id)).data;
    assert.equal(final.fair.finished,true);
    assert.equal(final.fair.verified,10);
    assert.equal(final.fair.log.watch.n,3);
    assert.equal(final.fair.log.alert.priority,report.priority);
    assert.ok(final.fair.log.alert.signals.includes('personal'));
    assert.ok(final.moves.every(m=>!('at' in m)));
    assert.ok((await a.get('/games/'+g.id)).data.replay.every(m=>!('at' in m)));
    assert.equal(final.item.report,'assistance');
    assert.equal((await admin.get('/admin/games')).data.items.length,1);
    const url='/admin/games/reports/'+report.id+'/recheck';
    assert.equal((await a.post(url)).status,403);
    assert.equal((await admin.post(url)).status,202);
    assert.equal((await admin.post(url)).status,409);
    assert.equal((await admin.post('/admin/games/'+item.id+'/decision',
      {decision:'dismissed',reason:'Проверено вручную',password:'AdminPass-12345'})).status,200);
    // A deeper analysis may contradict the first. Keep the initial reason,
    // never carry its score forward, and respect a manual decision.
    const cautious=createFairWorker(db,async opts=>{
      const first=await fake(opts);
      return {...first,rows:first.rows.map(r=>({...r,confirmed:false}))};
    });
    await cautious.take();
    const closed=(await admin.get('/admin/games/'+item.id)).data;
    assert.equal(closed.item.status,'dismissed');
    assert.equal(closed.fair.deep,true);
    assert.equal(closed.fair.alert,false);
    assert.equal(closed.fair.log.final.priority,final.fair.priority);
    assert.equal(closed.fair.log.watch.n,3);
    assert.ok(closed.fair.priority<closed.fair.log.alert.priority);
    assert.equal((await admin.get('/admin/games?scope=reports&q=river')).data.items.length,1);
    await db.run('DELETE FROM chess_games WHERE id=?',[g.id]);
    assert.equal((await admin.get('/admin/games/reports/'+report.id)).status,404);
    assert.equal(await db.get('SELECT * FROM chess_fair_jobs WHERE game_id=?',[g.id]),null);
  });
});

test('background queue independently replays active and final positions without user analysis',async t=>{
  const server=await startServer(),db=server.db,worker=server.app.locals.ctx.fair;
  t.after(async()=>{ await worker.stop(); await server.close(); });
  const a=new Client(server),b=new Client(server);
  await a.register('sundial');
  await b.register('cascade');
  const settings={mode:'quick',pace:'10+0',rated:true};
  await a.post('/games/start',settings);
  let g=(await b.post('/games/start',settings)).data;
  const waitFor=async finished=>{
    const deadline=Date.now()+15000;
    while(Date.now()<deadline) {
      const rows=await db.all('SELECT * FROM chess_fair_reports WHERE game_id=? AND finished=?',[g.id,finished]);
      if(rows.length===2) return rows;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.fail('No background report');
  };
  worker.start();
  for(const [i,m] of line().slice(0,16).entries()){
    const ans=await (i%2?b:a).post('/games/'+g.id+'/move',{move:m.lan,version:g.version});
    assert.equal(ans.status,200);
    g=ans.data;
  }
  const live=await waitFor(0);
  assert.ok(live.some(r=>JSON.parse(r.summary).n>0));
  assert.equal((await a.post('/games/'+g.id+'/resign',{version:g.version})).status,200);
  const finished=await waitFor(1);
  assert.deepEqual(finished.map(r=>r.id).sort(),live.map(r=>r.id).sort());
  assert.ok(finished.every(r=>Number.isInteger(JSON.parse(r.details).verified)));
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM chess_reviews')).n,0);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM chess_cases')).n,0);
});

test('the moderator queue orders by priority and paginates tied scores and unscored cases',async t=>{
  const server=await startServer(),db=server.db;
  t.after(()=>server.close());
  const admin=new Client(server),p=new Client(server),q=new Client(server);
  const uid=(await p.register('allegro')).data.user.id;
  const other=(await q.register('andante')).data.user.id;
  await admin.login('admin@example.com','AdminPass-12345');
  const when=new Date().toISOString();
  for(let i=0;i<35;i++) {
    const id='queue-'+i;
    await db.run(`INSERT INTO chess_games(id,mode,white_id,black_id,state,fen,updated_at,pace,rated,result)
      VALUES(?,'quick',?,?,'finished',?,?,'3+2',1,'0-1')`,[id,uid,other,new Chess().fen(),when]);
    await db.run(`INSERT INTO chess_cases(game_id,player_id,report,created_at)
      VALUES(?,?,'assistance',?)`,[id,uid,when]);
    if(i<33) await db.run(`INSERT INTO chess_fair_reports(game_id,player_id,pool,elo,finished,watched,priority,checked_at,ended_at,summary,details)
      VALUES(?,?,'blitz',500,1,0,?,?,?,'{}','{}')`,[id,uid,i===0?90:40,when,when]);
  }
  const page=(await admin.get('/admin/games')).data;
  assert.equal(page.items[0].priority,90);
  assert.equal(page.counts.pending,35);
  const rest=(await admin.get('/admin/games?before='+page.next)).data;
  assert.equal(rest.next,null);
  assert.deepEqual(rest.items.map(x=>x.priority),[40,40,40,null,null]);
  assert.equal(new Set([...page.items,...rest.items].map(x=>x.id)).size,35);
});

// Скачок силы игры относительно собственной истории.
const oldGame=(loss,n=12)=>({n,hits:3,close:4,loss,critical:5,criticalHits:2,tempo:6000,pace:'3+2'});
const longHistory=(base=140,count=12)=>Array.from({length:count},(_,i)=>oldGame(base+((i*37)%41)-20));
test('a sudden twenty-fold gain over a long personal history is reported as a surge',()=>{
  const r=assess(sample(14,{long:longHistory()}));
  const jump=r.details.surge;
  assert.ok(jump,'surge analysis exists');
  assert.equal(jump.unusual,true);
  assert.ok(jump.ratio>=10,`ratio ${jump.ratio}`);
  assert.ok(jump.z>=3);
  assert.ok(r.details.signals.some(s=>s.id==='surge'));
  assert.equal(r.watched,true);
});
test('a surge needs enough history, enough moves and a real gap',()=>{
  assert.equal(assess(sample(14,{long:longHistory(140,4)})).details.surge,null);
  assert.equal(assess(sample(14)).details.surge,null);
  const modest=assess(sample(14,{long:longHistory(12)}));
  assert.equal(modest.details.surge?.unusual??false,false);
  const noisy=Array.from({length:12},(_,i)=>oldGame(i%2?20:300));
  assert.equal(assess(sample(14,{long:noisy})).details.surge?.unusual??false,false);
});
test('a steadily improving player is not reported as a one-game surge',()=>{
  const steady=Array.from({length:12},(_,i)=>oldGame(Math.round(150*Math.pow(.8,11-i)))).reverse();
  const r=assess(sample(14,{long:steady}));
  assert.equal(r.details.surge?.unusual??false,false);
});
test('a surge never opens a case when the engine did not confirm the decisions',()=>{
  const unconfirmed=sample(14,{long:longHistory()});
  unconfirmed.rows=unconfirmed.rows.map(r=>({...r,confirmed:false}));
  assert.equal(assess(unconfirmed).alert,false);
});
