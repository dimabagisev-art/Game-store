import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client, rnd, fakeEnvelope, makeKey } from './helpers.js';

// Звонки 1.2.0: серверное состояние, занятость, история. Сценарий из ТЗ: A звонит B, B принимает, C пытается позвонить A.
const L = { register: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 }, api: { windowMs: 60000, limit: 100000 } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const kind of ['sqlite', 'pg']) {
  test(`звонки: состояния, занятость, история [${kind}]`, async (t) => {
    const srv = await startServer(kind, { limits: L, calls: { ringMs: 700, graceMs: 600, ringGraceMs: 300, invitesPerMin: 40 } });
    t.after(() => srv.close());
    const mk = async (n) => { const c = new Client(srv); const r = await c.register(n); c.id = r.data.user.id; return c; };
    const [a, b, c, d] = [await mk('alice'), await mk('bobby'), await mk('carol'), await mk('dave')];
    const dm = async (x, y) => (await x.post('/conversations/dm', { userId: y.id })).data.conversation.id;
    const ab = await dm(a, b), ca = await dm(c, a), cb = await dm(c, b), da = await dm(d, a);
    for (const x of [a, b, c, d]) await x.connect();
    const send = (x, o) => x.ws.send(JSON.stringify(o));
    const ev = (x, name, ms) => x.waitEvent((e) => e.t === name, ms);
    const env = fakeEnvelope(makeKey().keyId, makeKey().keyId);
    const drain = () => { for (const x of [a, b, c, d]) x.events.length = 0; };
    const invite = async (from, to, convId, cid, video = false) => { send(from, { t: 'call-invite', convId, cid, video }); };

    // --- 1. A звонит B, B принимает, они разговаривают
    drain();
    await invite(a, b, ab, 'call-ab-001');
    assert.equal((await ev(a, 'call-ack')).cid, 'call-ab-001');
    const ring = await ev(b, 'call-ring');
    assert.equal(ring.from, a.id); assert.equal(ring.kind, 'voice');
    // входящий звонок у B ещё НЕ «разговор»: C может звонить B? нет — B занят вызовом (но это «другой вызов», а не «разговаривает»)
    await invite(c, b, cb, 'call-cb-001');
    let f = await ev(c, 'call-fail');
    assert.equal(f.reason, 'busy_other', 'пока B звонят — это занятость другим вызовом, не «разговор»');
    send(b, { t: 'call-accept', cid: 'call-ab-001' });
    assert.equal((await ev(a, 'call-state')).state, 'accepted');
    send(a, { t: 'call-connected', cid: 'call-ab-001' });
    assert.equal((await ev(b, 'call-state', 2000)).state, 'accepted'); // свой accepted
    assert.equal((await ev(b, 'call-state')).state, 'active');

    // --- 2. C пытается позвонить A, пока A разговаривает → «Пользователь разговаривает»
    drain();
    await invite(c, a, ca, 'call-ca-001');
    f = await ev(c, 'call-fail');
    assert.equal(f.reason, 'in_call');
    assert.equal(f.entry.status, 'busy');
    // A видит попытку (звонок C пропущен) — исправление бага «не видно, что тебе звонили»
    const missedForA = await ev(a, 'call-ended');
    assert.equal(missedForA.status, 'busy'); assert.equal(missedForA.entry.callerId, c.id);

    // --- 3. сигналы идут только внутри живого звонка
    send(a, { t: 'sig', convId: ab, to: b.id, mid: rnd(), cid: 'call-ab-001', env });
    assert.equal((await ev(b, 'sig')).cid, 'call-ab-001');
    send(c, { t: 'sig', convId: ca, to: a.id, mid: rnd(), cid: 'call-ca-001', env });
    assert.equal((await ev(c, 'sig-fail')).reason, 'no_call');

    // --- 4. A завершает; C звонит A снова — получается
    await sleep(1100); // длительность > 0
    send(a, { t: 'call-end', cid: 'call-ab-001' });
    const ended = await ev(b, 'call-ended');
    assert.equal(ended.status, 'completed'); assert.ok(ended.duration >= 1, 'длительность посчитана сервером');
    drain();
    await invite(c, a, ca, 'call-ca-002');
    await ev(c, 'call-ack'); assert.equal((await ev(a, 'call-ring')).from, c.id);
    // A отклоняет
    send(a, { t: 'call-reject', cid: 'call-ca-002' });
    assert.equal((await ev(c, 'call-ended')).status, 'declined');

    // --- 5. отмена вызывающим
    drain();
    await invite(a, b, ab, 'call-ab-002');
    await ev(b, 'call-ring');
    send(a, { t: 'call-cancel', cid: 'call-ab-002' });
    assert.equal((await ev(b, 'call-ended')).status, 'cancelled');
    // отмена после отмены ничего не ломает, B свободен
    send(a, { t: 'call-cancel', cid: 'call-ab-002' });

    // --- 6. нет ответа
    drain();
    await invite(a, b, ab, 'call-ab-003');
    await ev(b, 'call-ring');
    const miss = await ev(a, 'call-ended', 2500);
    assert.equal(miss.status, 'missed');

    // --- 7. встречный вызов (glare): оба нажали «позвонить» одновременно — не «занят», а один звонок
    drain();
    await invite(a, b, ab, 'call-glare-a');
    await ev(b, 'call-ring');
    await invite(b, a, ab, 'call-glare-b');
    f = await ev(b, 'call-fail');
    assert.equal(f.reason, 'glare'); assert.equal(f.other, 'call-glare-a');
    send(b, { t: 'call-accept', cid: 'call-glare-a' });
    assert.equal((await ev(a, 'call-state')).state, 'accepted');
    send(a, { t: 'call-end', cid: 'call-glare-a' });
    assert.equal((await ev(b, 'call-ended')).status, 'failed'); // принят, но медиа не соединилось

    // --- 8. нельзя иметь два звонка одновременно
    drain();
    await invite(a, b, ab, 'call-dup-001');
    await ev(b, 'call-ring');
    await invite(a, d, da, 'call-dup-002');
    f = await ev(a, 'call-fail');
    assert.equal(f.reason, 'self_busy');
    send(a, { t: 'call-cancel', cid: 'call-dup-001' });
    await ev(b, 'call-ended');
    // повторное приглашение с тем же cid игнорируется (двойной клик)
    await invite(a, b, ab, 'call-dup-003'); await invite(a, b, ab, 'call-dup-003');
    await ev(b, 'call-ring');
    await sleep(100);
    assert.equal(b.events.filter((e) => e.t === 'call-ring').length, 0, 'дубль приглашения не звонит дважды');
    send(a, { t: 'call-cancel', cid: 'call-dup-003' });
    await ev(b, 'call-ended');

    // --- 9. обрыв связи во время разговора → звонок завершается, «занят» не зависает
    drain();
    await invite(a, b, ab, 'call-drop-001');
    await ev(b, 'call-ring'); send(b, { t: 'call-accept', cid: 'call-drop-001' });
    await ev(a, 'call-state'); send(a, { t: 'call-connected', cid: 'call-drop-001' });
    await sleep(50);
    b.ws.terminate();
    const dropped = await ev(a, 'call-ended', 3000);
    assert.equal(dropped.reason, 'connection_lost');
    await b.connect();
    assert.equal((await ev(b, 'call-sync')).call, null, 'после обрыва у B нет «висящего» звонка');
    drain();
    await invite(c, b, cb, 'call-after-drop'); await ev(c, 'call-ack'); // B больше не «занят»
    send(c, { t: 'call-cancel', cid: 'call-after-drop' }); await ev(b, 'call-ended');

    // --- 10. быстрое переподключение: звонок восстанавливается (call-sync)
    drain();
    await invite(a, b, ab, 'call-rec-001');
    await ev(b, 'call-ring'); send(b, { t: 'call-accept', cid: 'call-rec-001' });
    await ev(a, 'call-state');
    a.ws.terminate(); await sleep(100);
    await a.connect();
    const sync = await ev(a, 'call-sync');
    assert.equal(sync.call.cid, 'call-rec-001'); assert.equal(sync.call.role, 'caller'); assert.equal(sync.call.peerId, b.id);
    send(a, { t: 'call-end', cid: 'call-rec-001' }); await ev(b, 'call-ended');

    // --- 11. собеседник не в сети: звонок записывается как пропущенный
    b.ws.close(); await sleep(150);
    drain();
    await invite(a, b, ab, 'call-off-001');
    f = await ev(a, 'call-fail'); assert.equal(f.reason, 'offline'); assert.equal(f.entry.status, 'missed');
    await b.connect();

    // --- 12. выход из аккаунта завершает звонок сразу
    drain();
    await invite(a, b, ab, 'call-out-001'); await ev(b, 'call-ring');
    send(b, { t: 'call-accept', cid: 'call-out-001' }); await ev(a, 'call-state');
    assert.equal((await b.post('/auth/logout')).status, 200);
    const lo = await ev(a, 'call-ended', 3000);
    assert.equal(lo.reason, 'logout');

    // --- 13. история: обе стороны видят записи, порядок и стойкость (перелогин)
    const hist = async (x, conv) => (await x.get(`/conversations/${conv}/timeline`)).data.calls;
    const ha = await hist(a, ab);
    await b.login('bobby'); const hb = await hist(b, ab);
    assert.deepEqual(ha.map((x) => x.cid), hb.map((x) => x.cid), 'у обоих одинаковая история');
    const byCid = Object.fromEntries(ha.map((x) => [x.cid, x]));
    assert.equal(byCid['call-ab-001'].status, 'completed');
    assert.ok(byCid['call-ab-001'].duration >= 1);
    assert.equal(byCid['call-ab-002'].status, 'cancelled');
    assert.equal(byCid['call-ab-003'].status, 'missed');
    assert.equal(byCid['call-off-001'].status, 'missed');
    assert.equal(new Set(ha.map((x) => x.cid)).size, ha.length, 'дублей нет');
    // чужие не видят
    assert.equal((await d.get(`/conversations/${ab}/timeline`)).status, 404);
    // история в чате A–C: занят + отклонён
    const hc = await hist(c, ca);
    assert.deepEqual(hc.filter((x) => ['call-ca-001', 'call-ca-002'].includes(x.cid)).map((x) => x.status), ['busy', 'declined']);
    // колокольчик: у A есть уведомление о пропущенном звонке от C
    const notices = (await a.get('/notices')).data.items || [];
    assert.ok(notices.some((n) => n.kind === 'call_missed'), 'пропущенный звонок попал в уведомления');
  });
}
