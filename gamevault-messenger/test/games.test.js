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
    const played = (await act(a,training,'e2e4')).data;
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
      const g=(await a.post('/games/start',{mode:'bot',bot,coach,color})).data;
      const url='/games/'+g.id;
      assert.equal(g.color,color);
      assert.equal(g.moves.length,color==='w'?0:1);
      const version=g.version;
      assert.equal((await a.post(url+'/echo',{version})).status,409);
      assert.equal((await b.post(url+'/hint',{version})).status,404);
      const hint = (await a.post(url+'/hint',{version})).data;
      assert.ok(g.legal.includes(hint.lan));
      const first = (await act(a,g,hint.lan)).data;
      assert.equal((await a.post(url+'/hint',{version})).status,409);
      const reset = (await a.post(url+'/echo',{version:first.version})).data;
      assert.equal(reset.fen,g.fen);
      assert.equal(reset.deadline,first.deadline);
      assert.equal(reset.echo.fen,first.fen);
      assert.equal(reset.alternative,null);
      const second = (await act(a,reset,g.legal.find(m=>m!==hint.lan))).data;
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
});

test('короткой партии и быстрого дебюта недостаточно для сигнала', () => {
  const moves = Array.from({ length:40 }, (_, i) => ({ ms: i % 2 ? i * 450 : 4000 }));
  assert.equal(regularTiming(moves.slice(0,18), true), false);
  assert.equal(regularTiming(moves, false), false);
  assert.equal(regularTiming(moves, true), true);
});
