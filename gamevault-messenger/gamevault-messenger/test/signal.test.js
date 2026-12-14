import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client, rnd, fakeEnvelope, makeKey } from './helpers.js';

test('сигнализация звонков: пересылка только между участниками личного чата', async (t) => {
  const srv = await startServer('sqlite', { limits: { register: { windowMs: 60000, limit: 100 }, login: { windowMs: 60000, limit: 100 } } });
  t.after(() => srv.close());
  const mk = async (n) => { const c = new Client(srv); const r = await c.register(n); c.id = r.data.user.id; return c; };
  const [a, b, c] = [await mk('alice'), await mk('bobby'), await mk('carol')];
  const conv = (await a.post('/conversations/dm', { userId: b.id })).data.conversation.id;
  await a.connect(); await b.connect(); await c.connect();
  const env = fakeEnvelope(makeKey().keyId, makeKey().keyId);

  // сигнал без существующего звонка сервер не пропускает
  a.ws.send(JSON.stringify({ t: 'sig', convId: conv, to: b.id, mid: rnd(), cid: 'nocall01', env }));
  assert.equal((await a.waitEvent((e) => e.t === 'sig-fail')).reason, 'no_call');

  a.ws.send(JSON.stringify({ t: 'call-invite', convId: conv, cid: 'call0001', video: false }));
  await a.waitEvent((e) => e.t === 'call-ack'); await b.waitEvent((e) => e.t === 'call-ring');
  a.ws.send(JSON.stringify({ t: 'sig', convId: conv, to: b.id, mid: rnd(), cid: 'call0001', env }));
  const got = await b.waitEvent((e) => e.t === 'sig');
  assert.equal(got.from, a.id); assert.equal(got.convId, conv); assert.deepEqual(got.env, env);

  // посторонний не может звонить в чужой чат
  c.ws.send(JSON.stringify({ t: 'sig', convId: conv, to: b.id, mid: rnd(), cid: 'x', env }));
  assert.equal((await c.waitEvent((e) => e.t === 'sig-fail')).reason, 'forbidden');
  assert.equal(b.events.some((e) => e.t === 'sig'), false, 'Bobby ничего не получил от постороннего');

  // собеседник не в сети
  b.ws.close(); await new Promise((r) => setTimeout(r, 200));
  a.ws.send(JSON.stringify({ t: 'sig', convId: conv, to: b.id, mid: rnd(), cid: 'call2', env }));
  assert.equal((await a.waitEvent((e) => e.t === 'sig-fail')).reason, 'offline');

  // блокировка запрещает звонки
  await b.login('bobby'); await b.connect();
  await b.post('/blocks', { userId: a.id });
  a.ws.send(JSON.stringify({ t: 'sig', convId: conv, to: b.id, mid: rnd(), cid: 'call3', env }));
  assert.equal((await a.waitEvent((e) => e.t === 'sig-fail')).reason, 'forbidden');

  // в группе звонки не поддерживаются
  const g = (await a.post('/conversations/group', { title: 'G', memberIds: [c.id] })).data.conversation.id;
  a.ws.send(JSON.stringify({ t: 'sig', convId: g, to: c.id, mid: rnd(), cid: 'g', env }));
  assert.equal((await a.waitEvent((e) => e.t === 'sig-fail')).reason, 'forbidden');
});
