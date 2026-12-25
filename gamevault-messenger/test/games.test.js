import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client } from './helpers.js';
import { regularTiming } from '../server/games.js';

const password = 'AdminPass-12345';
const start = (c, mode, code) => c.post('/games/start', { mode, code });
const act = (c, g, move, extra = {}) => c.post(`/games/${g.id}/move`, { move, version: g.version, ...extra });

for (const db of ['sqlite', 'pg']) test(`GameVault Games [${db}]`, async t => {
  const s = await startServer(db);
  t.after(() => s.close());
  const user = async name => {
    const c = new Client(s);
    const res = await c.register(name);
    assert.equal(res.status, 201);
    c.id = res.data.user.id;
    return c;
  };
  const a = await user('atlas'), b = await user('raven'), c = await user('panda');
  const admin = new Client(s);
  await admin.login('admin@example.com', password);
  const ctx = s.app.locals.ctx;
  async function waitBot(client,g) {
    assert.ok(Date.parse(g.botDue) > g.now + 1000);
    assert.equal((await client.get('/games/'+g.id)).data.moves.length,g.moves.length);
    await ctx.db.run('UPDATE chess_games SET bot_due=updated_at WHERE id=?',[g.id]);
    return (await client.get('/games/'+g.id)).data;
  }
  await t.test('приватная комната, очередность, защита от повторов и мат', async () => {
    assert.equal((await start(new Client(s), 'bot')).status, 401);
    const room = (await start(a, 'room')).data;
    assert.equal(room.state, 'waiting');
    assert.equal((await start(a, 'quick')).status, 409);
    let g = (await start(b, 'join', room.room)).data;
    assert.equal(g.black, 'raven');
    assert.equal((await start(c, 'join', room.room)).status, 404);
    assert.equal((await c.get('/games/' + g.id)).status, 404);
    assert.equal((await act(b, g, 'e7e5')).status, 409);
    assert.equal((await act(c, g, 'a2a3')).status, 404);
    const [first, replay] = await Promise.all([act(a, g, 'f2f3'), act(a, g, 'f2f3')]);
    assert.deepEqual([first.status,replay.status].sort(), [200,409]);
    g = (await b.get('/games/' + g.id)).data;
    assert.deepEqual(g.moves, ['f3']);
    for (const [who, move] of [[b, 'e7e5'], [a, 'g2g4'], [b, 'd8h4']]) g = (await act(who, g, move)).data;
    assert.equal(g.reason, 'mate');
    assert.equal(g.result, '0-1');
    assert.equal((await act(a, g, 'b2b3')).status, 409);
    const l = (await a.get('/games')).data;
    assert.equal(l.current, null);
    assert.equal(l.recent[0].id, g.id);
    const path='/games/'+g.id+'/analysis';
    assert.equal((await c.post(path,{})).status,404);
    const report=await a.post(path,{});
    assert.equal(report.status,200);
    assert.equal(report.data.rows.length,4);
    assert.equal(report.data.rows.at(-1).mark,'#');
    assert.equal(report.data.rows.at(-1).best,'d8h4');
    assert.ok(report.data.accuracy.every(v=>v>=0 && v<=100));
    assert.deepEqual((await b.post(path,{})).data,report.data);
  });
  await t.test('античит, жалобы, права, ограничение и отмена', async () => {
    await start(a, 'quick');
    const g = (await start(b, 'quick')).data;
    assert.equal((await act(a, g, 'e2e4', { result: '1-0' })).status, 400);
    for (let i=0; i<3; i++) assert.equal((await act(a, g, 'a1a8')).status, 400);
    assert.equal((await a.get('/games/' + g.id)).data.fen, g.fen);
    const report = `/games/${g.id}/report`;
    assert.equal((await c.post(report, { reason: 'assistance' })).status, 404);
    for (let i=0; i<2; i++) await b.post(report, { reason: 'assistance' });
    assert.equal((await a.get('/admin/games')).status, 403);
    const cases = (await admin.get('/admin/games')).data;
    assert.equal(cases.items.length, 1);
    const [item] = cases.items;
    assert.equal(item.signal, 'illegal');
    assert.equal(item.report, 'assistance');
    assert.equal(item.player_id, a.id);
    assert.equal((await admin.get('/admin/games/' + item.id)).data.invalid, 4);
    const decision = `/admin/games/${item.id}/decision`;
    const data = { decision: 'limited', reason: 'Проверено вручную', password };
    assert.equal((await admin.post(decision, { ...data, password: '' })).status, 403);
    await admin.post(`/admin/users/${c.id}/role`, { role: 'moderator', password });
    assert.equal((await c.get('/admin/games')).status, 200);
    assert.equal((await admin.post(decision, data)).status, 200);
    assert.equal((await admin.post(decision, data)).status, 409);
    assert.equal((await start(a, 'quick')).status, 403);
    assert.equal((await a.get('/auth/me')).status, 200);
    assert.equal((await b.get('/games')).data.current, null);
    const training = (await start(a,'bot')).data;
    const played = await waitBot(a,(await act(a,training,'e2e4')).data);
    assert.equal(played.moves.length, 2);
    assert.ok(played.legal.length);
    await a.post(`/games/${played.id}/resign`, { version:played.version });
    assert.equal((await admin.post(decision, { ...data, decision: 'revoked' })).status, 200);
    assert.equal((await a.get('/games')).data.until, null);
  });
  await t.test('тренер подсказывает и сравнивает два варианта без возврата времени', async () => {
    assert.equal((await a.post('/games/start',{mode:'quick',coach:'takt'})).status,400);
    assert.equal((await a.post('/games/start',{mode:'bot',bot:'invalid'})).status,400);
    for(const [bot,coach,color] of [['lynx','takt','b'],['atlas','mira','w'],['fox','riff','w']]){
      let g=(await a.post('/games/start',{mode:'bot',bot,coach,color})).data;
      if(color==='b') g=await waitBot(a,g);
      const url='/games/'+g.id;
      assert.equal(g.color,color);
      assert.equal(g.moves.length,color==='w'?0:1);
      const version=g.version;
      assert.equal((await a.post(url+'/echo',{version})).status,409);
      assert.equal((await b.post(url+'/hint',{version})).status,404);
      const hint = (await a.post(url+'/hint',{version})).data;
      assert.ok(g.legal.includes(hint.lan));
      const first = await waitBot(a,(await act(a,g,hint.lan)).data);
      assert.equal((await a.post(url+'/hint',{version})).status,409);
      const reset = (await a.post(url+'/echo',{version:first.version})).data;
      assert.equal(reset.fen,g.fen);
      assert.equal(reset.deadline,first.deadline);
      assert.equal(reset.echo.fen,first.fen);
      assert.equal(reset.alternative,null);
      const second = await waitBot(a,(await act(a,reset,g.legal.find(m=>m!==hint.lan))).data);
      assert.equal(second.echo.fen,first.fen);
      assert.equal(second.alternative.fen,second.fen);
      assert.notEqual(second.fen,first.fen);
      assert.equal((await a.post(url+'/resign',{version:second.version})).status,200);
    }
  });
  await t.test('две одновременные заявки, защита от подсказок в сетевой партии', async () => {
    const pair=await Promise.all([start(a,'quick'),start(b,'quick')]);
    assert.deepEqual(pair.map(p=>p.status),[200,200]);
    const g=(await b.get('/games')).data.current;
    assert.equal(g.id,pair[0].data.id);
    assert.equal(g.state,'active');
    for (const action of ['hint','echo']) assert.equal((await b.post('/games/'+g.id+'/'+action,{version:g.version})).status,403);
    await a.post('/games/'+g.id+'/resign',{version:g.version});
  });
  await t.test('серверные часы, истечение приглашения и повтор позиции', async () => {
    const room = (await start(a, 'room')).data;
    await ctx.db.run('UPDATE chess_games SET deadline=? WHERE id=?', [new Date(0).toISOString(), room.id]);
    assert.equal((await a.get('/games')).data.current, null);
    await start(a, 'quick');
    let g = (await start(b, 'quick')).data;
    for (const move of ['g1f3','g8f6','f3g1','f6g8','g1f3','g8f6','f3g1','f6g8'])
      g = (await act(move[1] <= '3' ? a : b, g, move)).data;
    assert.equal(g.reason, 'repeat');
    await start(a, 'quick');
    g = (await start(b, 'quick')).data;
    await ctx.db.run('UPDATE chess_games SET deadline=? WHERE id=?', [new Date(0).toISOString(), g.id]);
    const expired = (await act(a, g, 'e2e4')).data;
    assert.equal(expired.reason, 'time');
    assert.equal(expired.result, '0-1');
    assert.equal(expired.moves.length, 0);
  });
  {
  const a=await user('bishop'), b=await user('rookie');
  const rated=(client,pace)=>client.post('/games/start',{mode:'quick',pace,rated:true});
  await t.test('очереди разделены, прибавка и расчёт Elo ровно один раз',async()=>{
    assert.equal((await rated(a,'5+17')).status,400);
    assert.equal((await a.post('/games/start',{mode:'bot',rated:true})).status,400);
    const room=(await rated(a,'3+2')).data;
    const other=(await rated(c,'10+0')).data;
    assert.notEqual(other.id,room.id);
    await c.post('/games/'+other.id+'/cancel',{version:other.version});
    let g=(await rated(b,'3+2')).data;
    assert.equal(g.id,room.id);
    assert.ok(g.rated);
    assert.equal((await a.post('/games/'+g.id+'/analysis',{})).status,409);
    g=(await act(a,g,'d2d4')).data;
    assert.ok(g.clocks.w>180000 && g.clocks.w<=182000);
    g=(await act(b,g,'d7d5')).data;
    const resign=()=>a.post('/games/'+g.id+'/resign',{version:g.version});
    const res=await Promise.all([resign(),resign()]);
    assert.deepEqual(res.map(x=>x.status).sort(),[200,409]);
    assert.deepEqual(res.find(x=>x.status===200).data.rating,{before:1200,change:-162,rd:290,provisional:true});
    const ratings=(await a.get('/games')).data.ratings;
    assert.deepEqual(ratings.blitz,{elo:1038,rd:290,provisional:true,peak:1200,losses:1,draws:0,wins:0});
    assert.equal(ratings.rapid.elo,1038, 'новый контроль начинается с ближайшего рейтинга, как на chess.com');
    assert.equal(ratings.rapid.rd,250);
    assert.equal(ratings.daily.elo,1200, 'ежедневные не наследуют');
    assert.equal((await b.get('/games')).data.ratings.blitz.elo,1362);
  });
  await t.test('ежедневная партия не занимает место в блице, таймер обновляется, ничья по согласию',async()=>{
    await rated(a,'3d');
    let g=(await rated(b,'3d')).data;
    const path='/games/'+g.id;
    assert.equal((await a.post(path+'/attention',{kind:'hidden',ply:0})).data.ok,false);
    assert.equal((await a.get('/games')).data.daily[0].mine,true);
    const room=(await start(a,'room')).data;
    assert.equal(room.state,'waiting');
    await a.post('/games/'+room.id+'/cancel',{version:room.version});
    g=(await act(a,g,'e2e4')).data;
    assert.equal(g.clocks.w,3*86400000);
    g=(await act(b,g,'e7e5')).data;
    g=(await a.post(path+'/draw',{version:g.version})).data;
    assert.equal(g.drawBy,a.id);
    assert.equal((await a.post(path+'/draw',{version:g.version})).status,409);
    g=(await b.post(path+'/draw',{version:g.version})).data;
    assert.equal(g.reason,'agreement');
    assert.equal((await b.get('/games')).data.ratings.daily.draws,1);
    assert.equal((await a.get('/games')).data.daily.length,0);
  });
  await t.test('смена вкладки учитывается только на своих ходах, без автоматических санкций',async()=>{
    await rated(a,'1+1');
    let g=(await rated(b,'1+1')).data;
    const path='/games/'+g.id+'/attention';
    assert.equal((await a.post(path,{kind:'hidden',ply:0,app:'Phone'})).status,400);
    assert.equal((await c.post(path,{kind:'hidden',ply:0})).status,404);
    assert.equal((await b.post(path,{kind:'hidden',ply:0})).data.ok,false);
    const line=['e2e4','e7e5','g1f3','b8c6','f1b5','a7a6','b5a4','g8f6','e1g1','f8e7','d2d3'];
    for(const [ply,move] of line.entries()) {
      if([0,4,8].includes(ply)){
        for(const kind of ['blur','hidden','hidden']) assert.ok((await a.post(path,{kind,ply})).data.ok);
        await ctx.db.run('UPDATE chess_attention SET left_at=? WHERE game_id=? AND ply=?',[new Date(Date.now()-3500).toISOString(),g.id,ply]);
        await a.post(path,{kind:'back',ply});
      }
      g=(await act(ply%2?b:a,g,move)).data;
    }
    const item=(await admin.get('/admin/games')).data.items.find(it=>it.game_id===g.id);
    assert.equal(item.signal,'focus');
    const {activity}=(await admin.get('/admin/games/'+item.id)).data;
    assert.equal(activity.events.length,3);
    assert.equal(activity.share,50);
    assert.equal((await a.get('/games')).data.until,null);
    await a.post('/games/'+g.id+'/resign',{version:g.version});
  });
  await t.test('школа сохраняет шаг, единое задание дня и защита рейтинга от повторов',async()=>{
    const rows=(await a.get('/games/school')).data;
    assert.match(rows[0].id,/^day-/);
    const study=(id,action='open',version,move)=>a.post('/games/school/'+id,{action,version,move});
    assert.equal((await study(rows[0].id)).data.fen,(await b.post('/games/school/'+rows[0].id,{})).data.fen);
    assert.equal((await study('alien','play',0,'e2e4')).data.lastSan,'c6');
    assert.equal((await study('alien')).data.progress,1);
    assert.equal((await study('alien','play',0,'d2d4')).status,409);
    const puzzle=(await study('mate-1')).data;
    assert.equal(puzzle.cue,null);
    const solve=()=>study('mate-1','play',0,'a1a8');
    const res=await Promise.all([solve(),solve()]);
    assert.deepEqual(res.map(x=>x.status).sort(),[200,409]);
    assert.ok(res.find(x=>x.status===200).data.delta>0);
    await study('mate-1','reset',1);
    await study('mate-1','play',2,'a1a8');
    const assisted=(await study('mate-2','hint',0)).data;
    await study('mate-2','play',1,assisted.hint);
    assert.equal((await a.get('/games')).data.ratings.puzzle.wins,1);
    assert.ok((await study('mate-3','play',0,'d7d5')).data.delta<0);
    assert.equal((await a.get('/games')).data.ratings.puzzle.losses,1);
  });
  }
});

test('короткой партии и быстрого дебюта недостаточно для сигнала', () => {
  const moves = Array.from({ length:40 }, (_, i) => ({ ms: i % 2 ? i * 450 : 4000 }));
  assert.equal(regularTiming(moves.slice(0,18), true), false);
  assert.equal(regularTiming(moves, false), false);
  assert.equal(regularTiming(moves, true), true);
});

test('перезапуск сохраняет время ответа бота и учебную позицию', async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'gv-school-'));
  const config={sqlitePath:join(dir,'arena.db')};
  let server=await startServer('sqlite',config);
  t.after(async()=>{await server.close(); await rm(dir,{recursive:true,force:true});});
  const client=new Client(server);
  await client.register('lyra');
  await client.post('/games/school/alien',{action:'play',version:0,move:'e2e4'});
  const g=(await client.post('/games/start',{mode:'bot',color:'b'})).data;
  assert.ok(g.botDue);
  await server.close();
  server=await startServer('sqlite',config);
  client.srv=server;
  assert.equal((await client.post('/games/school/alien',{})).data.progress,1);
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(g.botDue)-Date.now()+40)));
  const replay=(await client.get('/games/'+g.id)).data;
  assert.equal(replay.moves.length,1);
  assert.equal(replay.botDue,null);
  assert.ok(replay.clocks.w<=598500);
  assert.equal(replay.clocks.b,600000);
  assert.equal((await client.get('/games/'+g.id)).data.version,replay.version);
});

test('модерация сравнивает темп после дебюта только при достаточной истории', async()=>{
  const {paceHistory}=await import('../server/chess-league.js');
  const game=ms=>({id:'a',pace:'1+0',rated:1,white_id:1,
    moves:JSON.stringify(Array.from({length:20},(_,i)=>({ms:i<8 || i%2 ? 50:ms})))});
  const games=[game(2100),game(2200)];
  const db={all:async()=>games};
  assert.equal(await paceHistory(db,1,game(4500)),null);
  games.push(game(2700));
  assert.deepEqual(await paceHistory(db,1,game(4500)),{pace:'1+0',games:3,normal:2200,current:4500});
  assert.equal(await paceHistory(db,1,{...game(10),pace:'3d'}),null);
});

test('для спринта есть 20 разных позиций с единственным матом, свой рейтинг не затрагивается',async()=>{
  const {sprint}=await import('../server/chess-school.js');
  const {Chess}=await import('chess.js');
  assert.equal(new Set(sprint.map(d=>d.fen)).size,20);
  for(const d of sprint) {
    const game=new Chess(d.fen);
    assert.equal(game.moves().filter(m=>m.endsWith('#')).length,1);
    assert.ok(d.legal.includes(d.answer));
    game.move(d.answer);
    assert.ok(game.isCheckmate());
  }
});
