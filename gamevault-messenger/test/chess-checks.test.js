import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client } from './helpers.js';

for(const db of ['sqlite','pg']) test('fair-play receipts in a game involving the owner ['+db+']',async t=>{
  const server=await startServer(db);
  t.after(()=>server.close());
  const {fair}=server.app.locals.ctx;
  const owner=new Client(server),opponent=new Client(server),outsider=new Client(server);
  await owner.login('admin@example.com','AdminPass-12345');
  await opponent.register('coastline');
  await outsider.register('snowfall');
  const start=c=>c.post('/games/start',{mode:'quick',pace:'10+0',rated:true});
  await start(owner);
  let g=(await start(opponent)).data;
  const path='/games/'+g.id;
  const admin='/admin/games';
  const personal=()=>owner.get(admin+'/mine');
  assert.equal((await opponent.get(admin+'/mine')).status,403);
  const line='e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6b8'.split(' ');
  for(const [ply,move] of line.entries()) {
    const player=ply%2?opponent:owner;
    if(ply<6) {
      assert.equal((await player.post(path+'/attention',{kind:'hidden',ply})).data.ok,true);
      await server.db.run('UPDATE chess_attention SET left_at=? WHERE game_id=? AND ply=?',
        [new Date(Date.now()-3300).toISOString(),g.id,ply]);
      await player.post(path+'/attention',{kind:'back',ply});
    }
    const response=await player.post(path+'/move',{move,version:g.version});
    assert.equal(response.status,200);
    g=response.data;
  }
  assert.equal(await fair.take(),true);
  assert.equal((await owner.get(path+'/check')).status,404);
  assert.deepEqual((await personal()).data.items,[]);
  const cases=await server.db.all('SELECT * FROM chess_cases WHERE game_id=?',[g.id]);
  assert.equal(cases.length,2);
  assert.ok(cases.every(c=>c.signal==='focus'));
  assert.equal((await owner.get(admin)).data.items.length,0);
  assert.equal((await opponent.post(path+'/report',{reason:'assistance'})).status,200);
  assert.equal((await owner.post(path+'/resign',{version:g.version})).status,200);
  assert.equal((await owner.get(path+'/check')).data.status,'pending');
  assert.equal((await owner.get(path)).data.fairStatus,'pending');
  assert.equal((await outsider.get(path+'/check')).status,404);
  assert.equal((await personal()).data.items[0].reports,0);
  await server.db.run('UPDATE chess_fair_jobs SET failures=1 WHERE game_id=?',[g.id]);
  assert.equal((await owner.get(path+'/check')).data.status,'retry');
  assert.equal(await fair.take(),true);
  assert.deepEqual((await opponent.get(path+'/check')).data,{status:'short'});
  assert.equal((await owner.get('/games')).data.recent[0].fairStatus,'short');
  const row=(await personal()).data.items[0];
  assert.equal(row.reports,2);
  assert.equal(row.status,'short');
  assert.deepEqual(row.signals,{focus:2});
  assert.ok(row.decisions.length===2 && row.decisions.every(n=>n<row.minimum));
  assert.deepEqual(Object.keys(row).sort(),['at','black','checked','decisions','minimum','pace','reports','signals','status','white']);
  const reportId=(await server.db.get('SELECT id FROM chess_fair_reports WHERE game_id=?',[g.id])).id;
  assert.equal((await owner.get(admin+'?scope=reports')).data.items.length,0);
  assert.equal((await owner.get(admin+'/reports/'+reportId)).status,404);
  assert.equal((await owner.post(admin+'/reports/'+reportId+'/recheck')).status,404);
  for(const c of cases) {
    assert.equal((await owner.get(admin+'/'+c.id)).status,404);
    assert.equal((await owner.post(admin+'/'+c.id+'/decision',{decision:'dismissed'})).status,403);
  }
  await server.db.run('UPDATE chess_fair_reports SET priority=0 WHERE game_id=?',[g.id]);
  assert.equal((await owner.get(path+'/check')).data.status,'done');
  await server.db.run('UPDATE chess_fair_jobs SET requested=requested+1 WHERE game_id=?',[g.id]);
  assert.deepEqual((await opponent.get(path+'/check')).data,{status:'done'});
  await server.db.run('DELETE FROM chess_games WHERE id=?',[g.id]);
  assert.deepEqual((await personal()).data.items,[]);
  assert.equal((await owner.get(path+'/check')).status,404);
});

test('receipts are unavailable for practice and unrated games, including reported ones',async t=>{
  const server=await startServer();
  t.after(()=>server.close());
  const a=new Client(server),b=new Client(server);
  await a.register('juniper');
  await b.register('coconut');
  for(const mode of ['bot','quick']){
    let game=(await a.post('/games/start',{mode})).data;
    if(mode==='quick')game=(await b.post('/games/start',{mode})).data;
    const path='/games/'+game.id;
    await a.post(path+'/resign',{version:game.version});
    if(mode==='quick'){
      assert.equal((await a.post(path+'/report',{reason:'other'})).status,200);
      assert.ok(await server.app.locals.ctx.fair.take());
    }
    assert.equal((await a.get(path+'/check')).status,404);
    assert.ok(!('fairStatus' in (await a.get(path)).data));
  }
  assert.ok((await a.get('/games')).data.recent.every(g=>!('fairStatus' in g)));
});
