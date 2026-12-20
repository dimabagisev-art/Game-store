import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client, rnd } from './helpers.js';
import { scrub, deviceOf } from '../server/eventlog.js';

// ADMIN PANEL 2.0 и CALLS 2.0 (серверная часть): журнал событий, роли, экспорт, целостность, срок хранения IP, оповещения, диагностика звонков.
const L = { register: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 }, api: { windowMs: 60000, limit: 100000 } };
const PW = 'AdminPass-12345';

for (const kind of ['sqlite', 'pg']) {
  test(`админ-панель 2.0: журнал событий, роли, оповещения, диагностика звонков [${kind}]`, async (t) => {
    const srv = await startServer(kind, { limits: L, eventLog: { maxRows: 60, floodPerMin: 1000 }, calls: { ringMs: 2000, invitesPerMin: 100 } });
    t.after(() => srv.close());
    const ctx = srv.app.locals.ctx;
    const events = ctx.events;
    const mk = async (n) => { const c = new Client(srv); const r = await c.register(n); assert.equal(r.status, 201); c.id = r.data.user.id; return c; };
    const owner = new Client(srv);
    assert.equal((await owner.login('admin@example.com', PW)).status, 200);
    owner.id = (await owner.get('/auth/me')).data.user.id;
    const [obs, mod, alice, bob, user] = [await mk('observer1'), await mk('moder1'), await mk('alice'), await mk('bobby'), await mk('plain')];
    await t.test('ошибка контактного e-mail не оставляет частично сохранённых настроек',async () => {
      const initial = (await owner.get('/admin/settings')).data.settings;
      assert.equal((await owner.put('/admin/settings',{announcement:'test',registration_enabled:'0',contact_email:'wrong'})).status,400);
      assert.deepEqual((await owner.get('/admin/settings')).data.settings,initial);
    });
    const setRole = (c, role) => owner.post(`/admin/users/${c.id}/role`, { role, password: PW });

    await t.test('повторный пароль: без него роль не меняется, с ним — меняется', async () => {
      assert.equal((await owner.post(`/admin/users/${obs.id}/role`, { role: 'observer' })).status, 403);
      assert.equal((await owner.post(`/admin/users/${obs.id}/role`, { role: 'observer', password: 'wrong-password' })).status, 403);
      assert.equal((await setRole(obs, 'observer')).status, 200);
      assert.equal((await setRole(mod, 'moderator')).status, 200);
      await ctx.audit.flush();
      await events.flush();
      const ev = await events.query({ type: 'audit:admin_reauth_failed' });
      assert.ok(ev.items.length > 0);
    });

    await t.test('роли: наблюдатель только читает, обычный пользователь не видит ничего', async () => {
      for (const p of ['/admin/dashboard', '/admin/events', '/admin/events/types', '/admin/system', '/admin/calls/stats', '/admin/alerts']) {
        assert.equal((await obs.get(p)).status, 200, `наблюдатель читает ${p}`);
        assert.equal((await user.get(p)).status, 403, `пользователь не читает ${p}`);
        assert.equal((await new Client(srv).get(p)).status, 401, `аноним не читает ${p}`);
      }
      assert.equal((await obs.post('/admin/alerts/check')).status, 403, 'наблюдатель не управляет оповещениями');
      assert.equal((await obs.post('/admin/events/export', { password: 'x' })).status, 403, 'наблюдатель не экспортирует');
      assert.equal((await obs.post(`/admin/users/${user.id}/sanction`, { kind: 'warn', reason: 'тест' })).status, 403, 'наблюдатель не наказывает');
      assert.equal((await obs.put('/admin/settings', { registration_enabled: '0' })).status, 403);
      // модератору журнал событий не выдан, но оповещения он видит
      assert.equal((await mod.get('/admin/events')).status, 403);
      assert.equal((await mod.get('/admin/alerts')).status, 200);
      // наблюдателю нельзя выдать права на изменения, даже владельцем
      const r = await owner.put('/admin/roles/observer', { perms: ['logs.view', 'users.block', 'economy.adjust'], password: PW });
      assert.equal(r.status, 200);
      assert.deepEqual(r.data.perms, ['logs.view'], 'остаются только права на чтение');
      assert.equal((await owner.put('/admin/roles/observer', { perms: ['stats.view', 'users.view', 'reports.view', 'logs.view', 'monitor.view', 'alerts.view'], password: PW })).status, 200);
      // IP — только с правом users.view_private
      assert.equal((await obs.get('/admin/events?ip=127.0.0.1')).status, 403);
      assert.equal((await owner.get('/admin/events?ip=127.0.0.1')).status, 200);
    });

    await t.test('журнал: регистрации и входы записываются, секретов и открытого текста в нём нет', async () => {
      await new Client(srv).login('alice', 'Wrong-Password-1');
      await alice.login('alice').catch(() => {});
      await events.flush();
      const reg = await events.query({ type: 'audit:register' }, { withIp: true });
      assert.ok(reg.items.length >= 4, 'регистрации есть');
      assert.ok(reg.items.some((e) => e.ip), 'IP сохранён для события безопасности');
      const bad = await events.query({ type: 'audit:login_failed' });
      assert.ok(bad.items.length >= 1 && bad.items[0].result === 'fail' && bad.items[0].level === 'warning');
      // всё содержимое таблицы — без паролей и токенов
      const rows = await ctx.db.all('SELECT * FROM event_log');
      const blob = JSON.stringify(rows);
      for (const secret of ['Correct-Horse-9', PW, 'Wrong-Password-1']) assert.equal(blob.includes(secret), false, `в журнале нет «${secret}»`);
      assert.equal(blob.includes('password_hash'), false);
      // scrub убирает похожее на секреты
      assert.equal(scrub('password=hunter2 Authorization: Bearer abc.def'), 'password=[скрыто] Authorization=[скрыто]');
      assert.ok(!scrub('x'.repeat(120)).includes('xxxxxxxxxxxxxxxxxxxxxxxx'), 'длинные base64-подобные данные скрываются');
      assert.equal(deviceOf('Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit Chrome/120 Mobile Safari/537.36'), 'Chrome · Android · mobile');
    });

    await t.test('попытка несанкционированного доступа фиксируется', async () => {
      await user.get('/admin/stats');
      await events.flush();
      const r = await events.query({ type: 'unauthorized' });
      assert.ok(r.items.some((e) => e.userId === user.id && e.result === 'denied'), 'отказ в доступе записан');
      // обращение к журналу тоже записывается
      await obs.get('/admin/events');
      await events.flush();
      assert.ok((await events.query({ type: 'logs_access' })).items.some((e) => e.userId === obs.id || e.adminId === obs.id));
    });

    await t.test('цепочка хешей: подмена записи обнаруживается; IP стирается, а цепочка остаётся целой', async () => {
      await events.flush();
      assert.equal((await events.verify()).ok, true);
      const stats = (await owner.get('/admin/events/verify')).data;
      assert.equal(stats.events.ok, true); assert.equal(stats.audit.ok, true);
      // срок хранения IP: всё, что старше «будущего» порога, обезличивается
      const n = await events.redactIps(new Date(Date.now() + 86400_000).toISOString());
      assert.ok(n > 0, 'IP удалены');
      assert.equal((await ctx.db.get(`SELECT COUNT(*) AS n FROM event_log WHERE ip IS NOT NULL AND ip != 'ip-removed'`)).n, 0);
      assert.equal((await events.verify()).ok, true, 'после стирания IP цепочка цела');
      // подмена текста записи
      const row = await ctx.db.get('SELECT id FROM event_log ORDER BY id LIMIT 1 OFFSET 3');
      await ctx.db.run(`UPDATE event_log SET summary = 'подделано' WHERE id = ?`, [row.id]);
      const v = await events.verify();
      assert.equal(v.ok, false); assert.equal(v.brokenAt, row.id);
      assert.equal((await owner.get('/admin/events/verify')).data.events.ok, false);
    });

    await t.test('в API нет маршрутов изменения и удаления журнала', async () => {
      for (const m of ['put', 'patch', 'del']) {
        assert.ok([404, 405].includes((await owner[m]('/admin/events/1', {})).status), `${m} не поддерживается`);
      }
      assert.equal((await owner.del('/admin/events')).status, 404);
    });

    await t.test('экспорт: нужен пароль, формат CSV/JSON, факт экспорта в журнале действий', async () => {
      assert.equal((await owner.post('/admin/events/export', { format: 'csv' })).status, 403);
      const csv = await owner.post('/admin/events/export', { format: 'csv', password: PW, filters: { type: 'audit:register' } });
      assert.equal(csv.status, 200);
      const text = Buffer.isBuffer(csv.data) ? csv.data.toString('utf8') : String(csv.data);
      assert.ok(text.includes('audit:register') && text.split('\r\n')[0].includes('eventId'));
      const json = await owner.post('/admin/events/export', { format: 'json', password: PW });
      assert.equal(json.status, 200);
      const parsed = json.data;
      assert.ok(parsed.count > 0 && Array.isArray(parsed.events));
      await ctx.audit.flush();
      const a = await ctx.db.get(`SELECT COUNT(*) AS n FROM audit_log WHERE event = 'logs_export'`);
      assert.equal(Number(a.n), 2);
      assert.equal((await ctx.audit.verify()).ok, true);
    });

    await t.test('пагинация: keyset, без загрузки всего журнала', async () => {
      const p1 = (await owner.get('/admin/events?limit=5')).data;
      assert.equal(p1.items.length, 5); assert.ok(p1.next);
      const p2 = (await owner.get(`/admin/events?limit=5&before=${p1.next}`)).data;
      assert.ok(p2.items.every((e) => e.id < p1.next));
      assert.equal((await owner.get('/admin/events?limit=100000')).data.items.length <= 500, true);
      assert.equal((await owner.get('/admin/events?level=warning&type=audit:login_failed')).status, 200);
    });

    await t.test('звонки: диагностика, метрики, события; в журнале нет содержимого', async () => {
      const dm = (await alice.post('/conversations/dm', { userId: bob.id })).data.conversation.id;
      await alice.connect(); await bob.connect();
      const send = (x, o) => x.ws.send(JSON.stringify(o));
      const ev = (x, name) => x.waitEvent((e) => e.t === name, 3000);
      const drain = () => { alice.events.length = 0; bob.events.length = 0; };
      // 1) успешный звонок: создаётся запись с временем соединения
      send(alice, { t: 'call-invite', convId: dm, cid: 'diag-call-0001' });
      await ev(alice, 'call-ack'); await ev(bob, 'call-ring');
      send(bob, { t: 'call-accept', cid: 'diag-call-0001' });
      await new Promise((r) => setTimeout(r, 120));
      send(alice, { t: 'call-connected', cid: 'diag-call-0001' });
      await new Promise((r) => setTimeout(r, 1100));
      send(alice, { t: 'call-end', cid: 'diag-call-0001' });
      assert.equal((await ev(bob, 'call-ended')).status, 'completed');
      // 2) вызываемый не смог включить микрофон: звонящий видит «не получилось», а не «отклонил»
      drain();
      send(alice, { t: 'call-invite', convId: dm, cid: 'diag-call-0002' });
      await ev(alice, 'call-ack'); await ev(bob, 'call-ring');
      send(bob, { t: 'call-reject', cid: 'diag-call-0002', code: 'MIC_PERMISSION_DENIED' });
      const ended = await ev(alice, 'call-ended');
      assert.equal(ended.status, 'failed'); assert.equal(ended.reason, 'callee_media_error');
      // 3) звонящий не получил микрофон: отмена с кодом
      drain();
      send(alice, { t: 'call-invite', convId: dm, cid: 'diag-call-0003' });
      await ev(alice, 'call-ack'); await ev(bob, 'call-ring');
      send(alice, { t: 'call-cancel', cid: 'diag-call-0003', code: 'DEVICE_NOT_FOUND' });
      await ev(bob, 'call-ended');
      // 4) неизвестные коды игнорируются (нельзя записать произвольный текст)
      drain();
      send(alice, { t: 'call-invite', convId: dm, cid: 'diag-call-0004' });
      await ev(alice, 'call-ack'); await ev(bob, 'call-ring');
      send(bob, { t: 'call-reject', cid: 'diag-call-0004', code: '<script>alert(1)</script>' });
      assert.equal((await ev(alice, 'call-ended')).status, 'declined');
      await events.flush();
      const codes = (await ctx.db.all(`SELECT code FROM event_log WHERE type = 'call_error'`)).map((r) => r.code).sort();
      assert.deepEqual(codes, ['DEVICE_NOT_FOUND', 'MIC_PERMISSION_DENIED']);
      assert.ok((await events.query({ type: 'call_created' })).items.length >= 4);
      const stats = (await owner.get('/admin/calls/stats?days=1')).data;
      assert.equal(stats.successful, 1); assert.equal(stats.failed, 1); assert.ok(stats.avgConnectMs >= 100, 'среднее время соединения посчитано');
      assert.ok(stats.topFailures.some((f) => f.code === 'MIC_PERMISSION_DENIED'));
      assert.match(stats.note, /не записывается/);
      const call = await ctx.db.get(`SELECT fail_code FROM call_history WHERE cid = 'diag-call-0002'`);
      assert.equal(call.fail_code, 'MIC_PERMISSION_DENIED');
    });

    await t.test('оповещения: подбор паролей создаёт оповещение; обработать может только уполномоченный', async () => {
      const victim = new Client(srv);
      for (let i = 0; i < 12; i++) await victim.login('ghost' + i, 'nope-' + i);
      await events.flush();
      const r = await owner.post('/admin/alerts/check');
      assert.equal(r.status, 200); assert.ok(r.data.raised.includes('login_failures'));
      const list = (await obs.get('/admin/alerts')).data;
      const a = list.items.find((x) => x.kind === 'login_failures');
      assert.ok(a && ['warning', 'critical'].includes(a.level));
      assert.match(a.message, /неудачных входов/);
      assert.equal((await obs.post(`/admin/alerts/${a.id}/ack`)).status, 403);
      assert.equal((await owner.post(`/admin/alerts/${a.id}/ack`)).status, 200);
      assert.equal((await owner.post(`/admin/alerts/${a.id}/ack`)).status, 404, 'повторно обработать нельзя');
      // повторная проверка в рамках того же окна поднимает новое оповещение, а не дублирует открытое
      await owner.post('/admin/alerts/check'); await owner.post('/admin/alerts/check');
      const open = (await owner.get('/admin/alerts')).data.items.filter((x) => x.kind === 'login_failures');
      assert.equal(open.length, 1);
    });

    await t.test('система и панель: нет выдуманных показателей, есть пометка «недоступно»', async () => {
      const s = (await obs.get('/admin/system')).data;
      assert.equal(s.database.ok, true); assert.ok(s.database.pingMs >= 0);
      assert.ok(s.memory.rssMb > 0 && s.server.uptimeSec >= 0 && s.websocket.connections >= 2);
      assert.ok(Array.isArray(s.unavailable) && s.unavailable.length >= 3);
      if (kind === 'sqlite') assert.equal(s.database.sizeBytes, null, 'размер SQLite не выдумываем');
      const d = (await obs.get('/admin/dashboard')).data;
      assert.ok(d.users >= 6 && d.registrations24h >= 6 && d.health.database === true && Array.isArray(d.security));
      assert.ok(d.calls.total >= 3);
      const act = (await owner.get(`/admin/users/${alice.id}/activity`)).data;
      assert.ok(Array.isArray(act.admin) && Array.isArray(act.events));
    });

    await t.test('защита от переполнения: старые записи удаляются, цепочка остаётся проверяемой', async () => {
      // чистая цепочка (предыдущий тест намеренно её ломал)
      await ctx.db.run('DELETE FROM event_log'); await ctx.db.run('DELETE FROM event_log_checkpoints');
      const fresh = (await import('../server/eventlog.js')).createEventLog({ db: ctx.db, cfg: { eventLog: { maxRows: 60, floodPerMin: 100000 } } });
      for (let i = 0; i < 100; i++) await fresh.log({ type: `bulk_${i % 7}`, userId: i, summary: `n${i}` });
      await fresh.flush();
      assert.equal((await fresh.size()).rows, 100);
      const removed = await fresh.prune();
      assert.ok(removed >= 46);
      const size = (await fresh.size()).rows;
      assert.ok(size <= 60 && size >= 40, `осталось ${size}`);
      assert.equal((await fresh.verify()).ok, true, 'цепочка проверяется после очистки (контрольная точка)');
      // защита от потока одинаковых событий
      const flood = (await import('../server/eventlog.js')).createEventLog({ db: ctx.db, cfg: { eventLog: { maxRows: 1000, floodPerMin: 5 } } });
      const before = (await flood.size()).rows;
      for (let i = 0; i < 30; i++) flood.log({ type: 'spam_type', ip: '1.2.3.4' });
      await flood.flush();
      assert.equal((await flood.size()).rows - before, 5, 'одинаковых событий не больше лимита в минуту');
    });
  });
}
