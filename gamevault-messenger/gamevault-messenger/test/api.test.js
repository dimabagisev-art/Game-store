import test from 'node:test';
import assert from 'node:assert/strict';
import { solvePow, startServer, Client, makeKey, fakeEnvelope, rnd } from './helpers.js';

const KINDS = ['sqlite', 'pg'];

for (const kind of KINDS) {
  test(`сервер [${kind}]`, async (t) => {
    const srv = await startServer(kind, { mailTransport: 'memory', requireEmailVerification: false, limits: { register: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 }, mail: { windowMs: 60000, limit: 1000 }, send: { windowMs: 60000, limit: 1000 } } });
    t.after(() => srv.close());

    const mk = async (name) => {
      const c = new Client(srv);
      const r = await c.register(name);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const k = makeKey();
      c.key = k;
      c.id = r.data.user.id;
      assert.equal((await c.put('/keys', { publicJwk: k.pub })).data.keyId, k.keyId);
      return c;
    };
    const send = async (c, conv, memberIds, over = {}) => {
      const mid = rnd();
      const envelopes = {};
      for (const id of memberIds) envelopes[id] = fakeEnvelope(srv.keys[id], c.key.keyId);
      return { mid, res: await c.post(`/conversations/${conv}/messages`, { mid, envelopes, ...over }) };
    };
    srv.keys = {};

    const alice = await mk('alice');
    const bob = await mk('bob');
    const carol = await mk('carol');
    for (const c of [alice, bob, carol]) srv.keys[c.id] = c.key.keyId;

    await t.test('CSRF, боты и регистрация', async () => {
      const c = new Client(srv);
      let r = await c.req('POST', '/auth/login', { login: 'alice', password: 'x' }, { headers: { 'X-Requested-With': '' } });
      assert.equal(r.status, 403);
      r = await c.req('POST', '/auth/login', { login: 'alice', password: 'x' }, { headers: { Origin: 'https://evil.example' } });
      assert.equal(r.status, 403);
      const ft = (await c.get('/auth/form-token')).data.token;
      assert.equal((await c.post('/auth/register', { username: 'zed', email: 'z@example.com', password: 'Correct-Horse-9', ft, homepage_url: 'http://spam' })).status, 400);
      assert.equal((await c.post('/auth/register', { username: 'zed', email: 'z@example.com', password: 'Correct-Horse-9' })).status, 400);
      assert.equal((await c.post('/auth/register', { username: 'zed', email: 'z@example.com', password: '12345678', ft })).status, 400);
      assert.equal((await c.register('alice')).status, 409);
      assert.equal((await c.get('/conversations')).status, 401);
    });

    await t.test('вход, подбор пароля, сеансы', async () => {
      const sam = new Client(srv);
      assert.equal((await sam.register('sam')).status, 201);
      const c = new Client(srv);
      assert.equal((await c.login('sam', 'wrong-password-1')).status, 401);
      assert.equal((await c.login('nobody', 'wrong-password-1')).status, 401);
      let r = await c.login('SAM@example.com');
      assert.equal(r.status, 200);
      assert.equal(r.data.user.username, 'sam');
      assert.equal((await c.get('/auth/sessions')).data.items.length, 2);
      const other = new Client(srv);
      for (let i = 0; i < 2; i++) assert.equal((await other.login('sam', 'bad-password-1')).status, 401); // + одна неудача выше = 3
      // 3 неудачи подряд — включается CAPTCHA (proof-of-work); без решения вход закрыт даже с верным паролем
      r = await other.login('sam');
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'captcha_required');
      assert.equal((await other.login('sam', 'Correct-Horse-9', { powChallenge: r.data.pow.challenge, powNonce: 'нет' })).status, 403);
      // с решением, но неверным паролем — попытка засчитывается; после 5 неудач — блокировка
      for (let i = 0; i < 2; i++) {
        const cap = (await other.login('sam')).data.pow;
        assert.equal((await other.login('sam', 'bad-password-1', { powChallenge: cap.challenge, powNonce: solvePow(cap) })).status, 401);
      }
      r = await other.login('sam');
      assert.equal(r.status, 429, 'после 5 неудач вход заблокирован даже с верным паролем');
      // отзыв чужого сеанса
      const ss = (await c.get('/auth/sessions')).data.items;
      assert.ok(ss.find((s) => s.current));
      const old = ss.find((s) => !s.current);
      assert.equal((await c.del(`/auth/sessions/${old.id}`)).status, 200);
      assert.equal((await sam.get('/auth/me')).data.user, null, 'отозванный сеанс больше не работает');
      assert.equal((await c.get('/auth/sessions')).data.items.length, 1);
      // выход везде
      assert.equal((await c.post('/auth/logout-all')).status, 200);
      assert.equal((await c.get('/auth/me')).data.user, null);
    });

    await t.test('смена пароля и восстановление по письму', async () => {
      const c = new Client(srv);
      const w = await c.register('dave');
      assert.equal(w.status, 201);
      assert.equal((await c.post('/auth/change-password', { currentPassword: 'wrong', newPassword: 'New-Password-77' })).status, 400);
      assert.equal((await c.post('/auth/change-password', { currentPassword: 'Correct-Horse-9', newPassword: 'New-Password-77' })).status, 200);
      const anon = new Client(srv);
      const ft = (await anon.get('/auth/form-token')).data.token;
      assert.equal((await anon.post('/auth/forgot', { email: 'dave@example.com', ft })).status, 200);
      assert.equal((await anon.post('/auth/forgot', { email: 'ghost@example.com', ft })).status, 200, 'ответ одинаков для несуществующего email');
      const mail = srv.mailer.outbox.find((m) => m.to === 'dave@example.com' && /reset-password/.test(m.text));
      assert.ok(mail, 'письмо со ссылкой отправлено');
      const token = mail.text.match(/token=([\w-]+)/)[1];
      assert.equal((await anon.post('/auth/reset', { token, password: 'Another-Pass-88' })).status, 200);
      assert.equal((await anon.post('/auth/reset', { token, password: 'Another-Pass-99' })).status, 400, 'ссылка одноразовая');
      assert.equal((await c.get('/auth/me')).data.user, null, 'старые сеансы завершены');
      assert.equal((await new Client(srv).login('dave', 'Another-Pass-88')).status, 200);
    });

    await t.test('ключи шифрования', async () => {
      assert.equal((await alice.put('/keys', { publicJwk: { ...alice.key.pub, d: 'AAAA' } })).status, 400, 'приватную часть сервер не принимает');
      assert.equal((await alice.put('/keys', { publicJwk: { kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'b'.repeat(43) } })).status, 400, 'точка вне кривой');
      const r = await bob.get(`/keys/${alice.id}`);
      assert.equal(r.data.keyId, alice.key.keyId);
      assert.equal((await bob.get(`/keys/${alice.id}/${alice.key.keyId}`)).data.current, true);
      assert.equal((await bob.put('/key-backup', { blob: JSON.stringify({ v: 1, ct: 'x'.repeat(80) }) })).status, 200);
      assert.equal((await bob.get('/key-backup')).data.backup.blob.length > 50, true);
      assert.equal((await alice.get('/key-backup')).data.backup, null, 'копия видна только владельцу');
    });

    let dm;
    await t.test('личный чат: отправка, идемпотентность, конфликты ключей', async () => {
      assert.equal((await alice.post('/conversations/dm', { userId: alice.id })).status, 400);
      let r = await alice.post('/conversations/dm', { userId: bob.id });
      assert.equal(r.status, 201);
      dm = r.data.conversation.id;
      assert.equal((await bob.post('/conversations/dm', { userId: alice.id })).data.conversation.id, dm, 'чат единственный для пары');
      assert.equal((await carol.get(`/conversations/${dm}/messages`)).status, 404, 'посторонний не видит чат');

      const m1 = await send(alice, dm, [alice.id, bob.id]);
      assert.equal(m1.res.status, 201, JSON.stringify(m1.res.data));
      assert.equal(m1.res.data.seq, 1);
      const dup = await alice.post(`/conversations/${dm}/messages`, { mid: m1.mid, envelopes: { [alice.id]: fakeEnvelope(alice.key.keyId, alice.key.keyId), [bob.id]: fakeEnvelope(bob.key.keyId, alice.key.keyId) } });
      assert.equal(dup.data.duplicate, true);
      assert.equal(dup.data.seq, 1, 'повтор не создаёт дубликат');

      // без конверта для получателя / лишний получатель
      r = await alice.post(`/conversations/${dm}/messages`, { mid: rnd(), envelopes: { [alice.id]: fakeEnvelope(alice.key.keyId, alice.key.keyId) } });
      assert.equal(r.status, 409); assert.equal(r.data.code, 'members_changed');
      // устаревший ключ получателя
      const stale = fakeEnvelope(makeKey().keyId, alice.key.keyId);
      r = await alice.post(`/conversations/${dm}/messages`, { mid: rnd(), envelopes: { [alice.id]: fakeEnvelope(alice.key.keyId, alice.key.keyId), [bob.id]: stale } });
      assert.equal(r.status, 409); assert.equal(r.data.code, 'key_changed');
      // мусор вместо конверта
      r = await alice.post(`/conversations/${dm}/messages`, { mid: rnd(), envelopes: { [alice.id]: 'x', [bob.id]: {} } });
      assert.equal(r.status, 400);
      // сервер хранит только шифртекст
      const row = await srv.db.get('SELECT envelope FROM message_envelopes WHERE message_id = ? AND recipient_id = ?', [m1.res.data.id, bob.id]);
      assert.ok(!/hello|plain/i.test(row.envelope));

      const list = (await bob.get(`/conversations/${dm}/messages`)).data;
      assert.equal(list.items.length, 1);
      assert.equal(list.items[0].envelope.rk, bob.key.keyId);
      const listA = (await alice.get(`/conversations/${dm}/messages`)).data;
      assert.equal(listA.items[0].envelope.rk, alice.key.keyId, 'у отправителя своя копия');
    });

    await t.test('WebSocket: доставка, статусы, печатает, правка, удаление', async () => {
      // подключение без cookie / с чужим Origin отклоняется
      const { WebSocket } = await import('ws');
      const bad1 = new WebSocket(srv.origin.replace('http', 'ws') + '/ws', { headers: { Origin: srv.origin } });
      await new Promise((res) => { bad1.on('unexpected-response', (_q, r) => { assert.equal(r.statusCode, 401); res(); }); bad1.on('error', () => {}); });
      const bad2 = new WebSocket(srv.origin.replace('http', 'ws') + '/ws', { headers: { Origin: 'https://evil.example', Cookie: alice.cookie } });
      await new Promise((res) => { bad2.on('unexpected-response', (_q, r) => { assert.equal(r.statusCode, 403); res(); }); bad2.on('error', () => {}); });

      await alice.connect(); await bob.connect();
      alice.events.length = 0; bob.events.length = 0;
      const m = await send(alice, dm, [alice.id, bob.id]);
      const ev = await bob.waitEvent((e) => e.t === 'message');
      assert.equal(ev.message.mid, m.mid);
      assert.equal(ev.message.envelope.rk, bob.key.keyId);
      const rc = await alice.waitEvent((e) => e.t === 'receipt' && e.deliveredSeq >= m.res.data.seq);
      assert.equal(rc.userId, bob.id, 'онлайн-получатель — «доставлено»');

      assert.equal((await bob.post(`/conversations/${dm}/read`, { upTo: m.res.data.seq })).status, 200);
      const rd = await alice.waitEvent((e) => e.t === 'receipt' && e.readSeq === m.res.data.seq);
      assert.equal(rd.userId, bob.id, '«прочитано»');
      const cv = (await bob.get('/conversations')).data.items.find((c) => c.id === dm);
      assert.equal(cv.unread, 0);
      const cva = (await alice.get('/conversations')).data.items.find((c) => c.id === dm);
      assert.equal(cva.members.find((x) => x.userId === bob.id).readSeq, m.res.data.seq);

      bob.ws.send(JSON.stringify({ t: 'typing', convId: dm, on: true }));
      assert.equal((await alice.waitEvent((e) => e.t === 'typing')).userId, bob.id);

      // правка: только автор, ревизия растёт
      const env = { [alice.id]: fakeEnvelope(alice.key.keyId, alice.key.keyId), [bob.id]: fakeEnvelope(bob.key.keyId, alice.key.keyId) };
      assert.equal((await bob.put(`/conversations/${dm}/messages/${m.res.data.id}`, { rev: 1, envelopes: env })).status, 403);
      assert.equal((await alice.put(`/conversations/${dm}/messages/${m.res.data.id}`, { rev: 1, envelopes: env })).status, 200);
      const ed = await bob.waitEvent((e) => e.t === 'edited');
      assert.equal(ed.message.rev, 1);
      assert.equal(ed.message.envelope.c, env[bob.id].c);
      assert.equal((await alice.put(`/conversations/${dm}/messages/${m.res.data.id}`, { rev: 1, envelopes: env })).status, 400, 'ревизия должна расти');

      // удаление для себя / для всех
      assert.equal((await bob.del(`/conversations/${dm}/messages/${m.res.data.id}?scope=all`)).status, 403);
      assert.equal((await alice.del(`/conversations/${dm}/messages/${m.res.data.id}?scope=all`)).status, 200);
      await bob.waitEvent((e) => e.t === 'deleted');
      const after = (await bob.get(`/conversations/${dm}/messages`)).data.items.find((x) => x.id === m.res.data.id);
      assert.equal(after.deleted, true);
      assert.equal(after.envelope, null, 'после удаления шифртекст стёрт');
      const left = await srv.db.get('SELECT COUNT(*) AS n FROM message_envelopes WHERE message_id = ?', [m.res.data.id]);
      assert.equal(Number(left.n), 0);
    });

    await t.test('закрепы, архив, заметки себе', async () => {
      const m = await send(bob, dm, [alice.id, bob.id]);
      assert.equal((await alice.post(`/conversations/${dm}/pins`, { messageId: m.res.data.id })).status, 201);
      const one = (await bob.get(`/conversations/${dm}`)).data;
      assert.equal(one.pins.length, 1);
      assert.equal((await alice.del(`/conversations/${dm}/pins/${m.res.data.id}`)).status, 200);
      assert.equal((await alice.patch(`/conversations/${dm}/me`, { archived: true })).data.conversation.me.archived, true);
      assert.equal((await alice.get('/conversations')).data.items.some((c) => c.id === dm), false);
      assert.equal((await alice.get('/conversations?archived=1')).data.items.some((c) => c.id === dm), true);
      const sv = (await alice.post('/conversations/saved')).data.conversation;
      assert.equal(sv.kind, 'saved');
      assert.equal((await alice.post('/conversations/saved')).data.conversation.id, sv.id);
      const s = await send(alice, sv.id, [alice.id]);
      assert.equal(s.res.status, 201);
    });

    await t.test('приватность и блокировка', async () => {
      assert.equal((await alice.patch('/me/privacy', { lastSeen: 'nobody', message: 'contacts', receipts: false })).status, 200);
      const ghost = (await bob.get(`/users/${alice.id}`)).data.user;
      assert.ok(!ghost.lastSeenAt, 'последний визит скрыт');
      assert.equal((await carol.post('/conversations/dm', { userId: alice.id })).status, 403, 'писать могут только контакты');
      assert.equal((await alice.post('/contacts', { userId: carol.id })).status, 201);
      assert.equal((await carol.post('/conversations/dm', { userId: alice.id })).status, 201);
      // receipts=false у читателя — отправитель не видит прочтения
      const dm2 = (await carol.post('/conversations/dm', { userId: alice.id })).data.conversation.id;
      const m = await send(carol, dm2, [alice.id, carol.id]);
      await alice.post(`/conversations/${dm2}/read`, { upTo: m.res.data.seq });
      const view = (await carol.get('/conversations')).data.items.find((c) => c.id === dm2);
      assert.equal(view.members.find((x) => x.userId === alice.id).readSeq, null);
      // блокировка
      assert.equal((await alice.post('/blocks', { userId: carol.id })).status, 201);
      assert.equal((await carol.post(`/conversations/${dm2}/messages`, { mid: rnd(), envelopes: { [alice.id]: fakeEnvelope(alice.key.keyId, carol.key.keyId), [carol.id]: fakeEnvelope(carol.key.keyId, carol.key.keyId) } })).status, 403);
      assert.equal((await carol.get(`/users/by-username/alice`)).status, 404, 'заблокировавший скрыт');
      assert.equal((await alice.del(`/blocks/${carol.id}`)).status, 200);
      await alice.patch('/me/privacy', { lastSeen: 'everyone', message: 'everyone', receipts: true });
    });

    let group;
    await t.test('группы: роли, права, состав', async () => {
      let r = await alice.post('/conversations/group', { title: 'Team', memberIds: [bob.id, carol.id] });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      group = r.data.conversation.id;
      assert.equal(r.data.conversation.members.length, 3);
      // сообщение требует конверты для ВСЕХ участников
      let m = await send(alice, group, [alice.id, bob.id]);
      assert.equal(m.res.status, 409);
      m = await send(alice, group, [alice.id, bob.id, carol.id]);
      assert.equal(m.res.status, 201);
      // обычный участник не управляет группой
      assert.equal((await bob.patch(`/conversations/${group}`, { title: 'Hack' })).status, 403);
      assert.equal((await bob.del(`/conversations/${group}/members/${carol.id}`)).status, 403);
      assert.equal((await bob.post(`/conversations/${group}/members`, { userIds: [] })).status, 403, 'приглашать могут админы');
      // только админы пишут
      assert.equal((await alice.patch(`/conversations/${group}`, { permSend: 'admins' })).status, 200);
      assert.equal((await send(bob, group, [alice.id, bob.id, carol.id])).res.status, 403);
      assert.equal((await alice.patch(`/conversations/${group}/members/${bob.id}`, { role: 'admin' })).status, 200);
      assert.equal((await send(bob, group, [alice.id, bob.id, carol.id])).res.status, 201);
      assert.equal((await bob.patch(`/conversations/${group}/members/${carol.id}`, { role: 'admin' })).status, 403, 'роли меняет владелец');
      // удаление участника: новые сообщения ему недоступны
      assert.equal((await alice.del(`/conversations/${group}/members/${carol.id}`)).status, 200);
      assert.equal((await carol.get(`/conversations/${group}/messages`)).status, 404);
      assert.equal((await send(alice, group, [alice.id, bob.id, carol.id])).res.status, 409);
      const ok = await send(alice, group, [alice.id, bob.id]);
      assert.equal(ok.res.status, 201);
      assert.equal(Number((await srv.db.get('SELECT COUNT(*) AS n FROM message_envelopes WHERE message_id = ? AND recipient_id = ?', [ok.res.data.id, carol.id])).n), 0);
      // добавленный позже не получает старую историю
      assert.equal((await alice.post(`/conversations/${group}/members`, { userIds: [carol.id] })).status, 201);
      srv.keys[carol.id] = carol.key.keyId;
      const hist = (await carol.get(`/conversations/${group}/messages`)).data.items;
      assert.equal(hist.length, 0, 'история до вступления недоступна (нет конвертов)');
      // выход владельца передаёт права
      assert.equal((await alice.post(`/conversations/${group}/leave`)).status, 200);
      const g = (await bob.get(`/conversations/${group}`)).data.conversation;
      assert.ok(g.members.some((x) => x.role === 'owner'));
      assert.equal(g.members.length, 2);
    });

    await t.test('зашифрованные файлы', async () => {
      const blob = Buffer.from(rnd(200));
      let r = await alice.post(`/conversations/${dm}/files`, blob, { raw: true, headers: { 'Content-Type': 'application/octet-stream' } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const id = r.data.id;
      const dl = await bob.get(`/files/${id}`);
      assert.equal(dl.status, 200);
      assert.ok(Buffer.compare(dl.data, blob) === 0);
      assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
      assert.equal((await carol.get(`/files/${id}`)).status, 404, 'посторонним файл недоступен');
      assert.equal((await new Client(srv).get(`/files/${id}`)).status, 401);
      r = await carol.post(`/conversations/${dm}/files`, blob, { raw: true, headers: { 'Content-Type': 'application/octet-stream' } });
      assert.equal(r.status, 404);
      assert.equal((await bob.del(`/files/${id}`)).status, 200);
      assert.equal((await alice.get(`/files/${id}`)).status, 200, 'удалить может только владелец загрузки');
      assert.equal((await alice.del(`/files/${id}`)).status, 200);
      assert.equal((await alice.get(`/files/${id}`)).status, 404);
      assert.equal((await alice.get('/storage')).data.files, 0);
    });

    await t.test('жалобы и админ-панель', async () => {
      assert.equal((await bob.post('/reports', { userId: carol.id, category: 'spam', excerpt: 'цитата' })).status, 201);
      assert.equal((await bob.post('/reports', { userId: carol.id, reason: 'spam' })).status, 409);
      assert.equal((await bob.post('/reports', { userId: bob.id, reason: 'spam' })).status, 400);
      assert.equal((await bob.get('/admin/stats')).status, 403);
      assert.equal((await new Client(srv).get('/admin/stats')).status, 401);

      const admin = new Client(srv);
      assert.equal((await admin.login('admin@example.com', 'AdminPass-12345')).status, 200);
      const st = (await admin.get('/admin/stats')).data;
      assert.ok(st.users >= 4 && st.messages >= 3 && st.openReports === 1);
      assert.ok(!JSON.stringify(st).includes('envelope'));
      const rep = (await admin.get('/admin/reports')).data.items[0];
      assert.equal(rep.excerptUnverified, true);
      assert.equal((await admin.post(`/admin/reports/${rep.id}/status`, { status: 'resolved', note: 'ок' })).status, 200);
      assert.equal((await admin.post(`/admin/reports/999999/status`, { status: 'resolved' })).status, 404);

      const found = (await admin.get('/admin/users?q=car')).data;
      assert.equal(found.items.length, 1);
      // блокировка (бан) выкидывает пользователя и не обходится повторным входом
      const ban = await admin.post(`/admin/users/${carol.id}/sanction`, { kind: 'ban', duration: '1h', reason: 'тест бана' });
      assert.equal(ban.status, 201);
      assert.equal((await carol.get('/auth/me')).data.user, null);
      const relog = await new Client(srv).login('carol');
      assert.equal(relog.status, 403);
      assert.equal(relog.data.code, 'banned');
      assert.equal(relog.data.ban.reason, 'тест бана');
      assert.equal((await admin.post(`/admin/sanctions/${ban.data.id}/revoke`, { reason: 'ошибка' })).status, 200);
      // ссылка сброса при выключенной почте
      const link = (await admin.post(`/admin/users/${bob.id}/reset-link`)).data.link;
      assert.match(link, /reset-password\?token=/);
      // защита единственного администратора
      const adminId = (await admin.get('/auth/me')).data.user.id;
      assert.equal((await admin.post(`/admin/users/${adminId}/role`, { role: 'user' })).status, 403);
      assert.equal((await admin.post(`/admin/users/${adminId}/sanction`, { kind: 'ban', duration: '1h', reason: 'сам себя' })).status, 403);
      // настройки
      assert.equal((await admin.put('/admin/settings', { registration_enabled: '0', announcement: 'Тех. работы' })).status, 200);
      const cfg = (await new Client(srv).get('/config')).data;
      assert.equal(cfg.registrationEnabled, false);
      assert.equal(cfg.announcement, 'Тех. работы');
      assert.equal((await new Client(srv).register('late')).status, 403);
      await admin.put('/admin/settings', { registration_enabled: '1' });
      assert.ok((await admin.get('/admin/audit')).data.items.some((x) => x.event === 'sanction_ban'));
    });

    await t.test('удаление аккаунта', async () => {
      const c = await mk('erin');
      srv.keys[c.id] = c.key.keyId;
      const cid = (await c.post('/conversations/dm', { userId: bob.id })).data.conversation.id;
      await send(c, cid, [c.id, bob.id]);
      assert.equal((await c.post('/auth/delete-account', { password: 'wrong' })).status, 400);
      assert.equal((await c.post('/auth/delete-account', { password: 'Correct-Horse-9' })).status, 200);
      assert.equal((await new Client(srv).login('erin')).status, 401);
      const u = (await bob.get(`/users/${c.id}`)).data.user;
      assert.equal(u.displayName, 'Удалённый аккаунт');
      assert.equal(await srv.db.get('SELECT email FROM users WHERE id = ?', [c.id]).then((x) => x.email), null);
    });
  });
}
