import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client, makeKey, fakeEnvelope, rnd } from './helpers.js';
import { hotp } from '../server/totp.js';

// Тесты второго пакета функций: роли, наказания, антиспам, новости, обращения, безопасность, «уникальные» возможности.
// Запускаются на SQLite и на PostgreSQL (PGlite).

const PAST = () => new Date(Date.now() - 3 * 3600_000).toISOString();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

for (const kind of ['sqlite', 'pg']) {
  test(`функции пакета 2 [${kind}]`, async (t) => {
    const srv = await startServer(kind, {
      mailTransport: 'memory', requireEmailVerification: false,
      limits: { api: { windowMs: 60000, limit: 100000 }, upload: { windowMs: 60000, limit: 1000 }, keys: { windowMs: 60000, limit: 100000 }, register: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 }, mail: { windowMs: 60000, limit: 1000 }, send: { windowMs: 60000, limit: 1000 }, report: { windowMs: 60000, limit: 1000 }, search: { windowMs: 60000, limit: 1000 } },
      spam: { sameFpChats: 3, sameFpCount: 4, newDmSoftNew: 4, newDmHardNew: 6 },
    });
    t.after(() => srv.close());
    const keys = {};
    const mk = async (name, over = {}) => {
      const c = new Client(srv);
      const r = await c.register(name, over);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      c.key = makeKey(); c.id = r.data.user.id; keys[c.id] = c.key.keyId; c.name = name;
      assert.equal((await c.put('/keys', { publicJwk: c.key.pub })).status, 200);
      return c;
    };
    const env = (from, ids) => Object.fromEntries(ids.map((id) => [id, fakeEnvelope(keys[id], from.key.keyId)]));
    const send = async (c, conv, ids, over = {}) => c.post(`/conversations/${conv}/messages`, { mid: rnd(), envelopes: env(c, ids), ...over });
    const dm = async (a, b) => (await a.post('/conversations/dm', { userId: b.id })).data.conversation?.id;
    const tick = () => srv.app.locals.maintenance.tick();

    const owner = new Client(srv);
    assert.equal((await owner.login('admin@example.com', 'AdminPass-12345')).status, 200);
    owner.id = (await owner.get('/auth/me')).data.user.id;
    assert.equal((await owner.get('/auth/me')).data.user.role, 'owner');

    await t.test('удаление аккаунта администратором требует причину и записывает её в аудит', async () => {
      const victim = await mk('delete_reason_test');
      assert.equal((await owner.del(`/admin/users/${victim.id}`)).status, 400);
      const r = await owner.req('DELETE', `/admin/users/${victim.id}`, { reason: 'Повторное нарушение правил', password: 'AdminPass-12345' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const entry = await srv.db.get("SELECT reason FROM audit_log WHERE event = 'admin_delete_user' AND target = ? ORDER BY id DESC LIMIT 1", [String(victim.id)]);
      assert.equal(entry?.reason, 'Повторное нарушение правил');
      const user = await srv.db.get('SELECT status FROM users WHERE id = ?', [victim.id]);
      assert.equal(user?.status, 'deleted');
    });

    // ---------------------------------------------------------------- роли и права
    const mod = await mk('mod1'), sup = await mk('sup1'), adm = await mk('adm1'), vic = await mk('victim'), vic2 = await mk('victim2');
    await t.test('роли: назначает только владелец, права проверяются на сервере', async () => {
      assert.equal((await vic.get('/admin/me')).status, 403);
      assert.equal((await vic.get('/admin/stats')).status, 403);
      assert.equal((await new Client(srv).get('/admin/stats')).status, 401);
      for (const [c, role] of [[mod, 'moderator'], [sup, 'support'], [adm, 'administrator']]) {
        assert.equal((await owner.post(`/admin/users/${c.id}/role`, { password: 'AdminPass-12345', role, reason: 'тест' })).status, 200);
      }
      assert.equal((await owner.post(`/admin/users/${vic.id}/role`, { password: 'AdminPass-12345', role: 'owner' })).status, 400, 'owner назначить нельзя');
      assert.equal((await owner.post(`/admin/users/${owner.id}/role`, { password: 'AdminPass-12345', role: 'user' })).status, 403, 'владелец не меняет себя');
      // администратор не повышает себя и не назначает роли
      assert.equal((await adm.post(`/admin/users/${adm.id}/role`, { role: 'administrator' })).status, 403);
      assert.equal((await adm.post(`/admin/users/${vic.id}/role`, { role: 'moderator' })).status, 403);
      assert.equal((await adm.get('/admin/roles')).status, 403);
      assert.equal((await mod.post(`/admin/users/${mod.id}/role`, { role: 'administrator' })).status, 403);
      assert.equal((await adm.get('/admin/audit')).status, 403, 'журнал — только владельцу');
      assert.equal((await mod.get('/admin/audit')).status, 403);
      assert.equal((await adm.put('/admin/settings', { announcement: 'x' })).status, 403);
      // профиль сотрудника показывает набор прав
      const me = (await mod.get('/auth/me')).data.user;
      assert.equal(me.role, 'moderator');
      assert.ok(me.perms.includes('users.warn') && !me.perms.includes('users.block'));
    });

    await t.test('модератор и поддержка: ограниченные действия, нет секретных данных', async () => {
      // нельзя банить, бессрочно наказывать, трогать вышестоящих
      assert.equal((await mod.post(`/admin/users/${vic.id}/sanction`, { kind: 'ban', duration: '1h', reason: 'нарушение' })).status, 403);
      assert.equal((await mod.post(`/admin/users/${vic.id}/sanction`, { kind: 'mute', duration: 'permanent', reason: 'нарушение' })).status, 403);
      assert.equal((await mod.post(`/admin/users/${adm.id}/sanction`, { kind: 'warn', reason: 'нарушение' })).status, 403);
      assert.equal((await mod.post(`/admin/users/${owner.id}/sanction`, { kind: 'warn', reason: 'нарушение' })).status, 403);
      assert.equal((await mod.post(`/admin/users/${vic.id}/sanction`, { kind: 'warn', reason: 'ab' })).status, 400, 'нужна причина');
      assert.equal((await mod.post(`/admin/users/${vic.id}/sanction`, { kind: 'warn', reason: 'грубое общение' })).status, 201);
      const notices = (await vic.get('/notices')).data;
      assert.ok(notices.items.some((n) => n.kind === 'warning' && n.data.reason === 'грубое общение'));
      // нет e-mail и IP
      const list = (await mod.get('/admin/users?q=victim')).data.items;
      assert.ok(list.length >= 1 && list.every((u) => u.email === undefined));
      assert.equal((await mod.get('/admin/users?q=victim@example.com')).data.items.length, 0, 'поиск по e-mail модератору недоступен');
      const prof = (await mod.get(`/admin/users/${vic.id}`)).data;
      assert.equal(prof.user.email, undefined);
      assert.equal(prof.sessions, undefined);
      assert.ok(prof.history.some((h) => h.kind === 'warn'));
      // администратор видит больше
      assert.equal((await adm.get(`/admin/users/${vic.id}`)).data.user.email, 'victim@example.com');
      assert.ok((await adm.get(`/admin/users/${vic.id}`)).data.sessions.length >= 1);
      // поиск по ID и @username
      assert.equal((await mod.get(`/admin/users?q=${vic.id}`)).data.items.some((u) => u.id === vic.id), true);
      assert.equal((await mod.get('/admin/users?q=@victim2')).data.items[0].username, 'victim2');
      // поддержка: смотрит, но не наказывает и не решает жалобы
      assert.equal((await sup.get(`/admin/users/${vic.id}`)).status, 200);
      assert.equal((await sup.post(`/admin/users/${vic.id}/sanction`, { kind: 'warn', reason: 'нарушение' })).status, 403);
      assert.equal((await sup.post(`/admin/users/${vic.id}/logout-all`)).status, 403);
    });

    await t.test('владелец настраивает права ролей; журнал фиксирует старое и новое значение', async () => {
      assert.equal((await mod.post(`/admin/users/${vic2.id}/sanction`, { kind: 'ban', duration: '1h', reason: 'тест' })).status, 403);
      const before = (await owner.get('/admin/roles')).data.roles.moderator;
      assert.ok(!before.includes('users.block'));
      assert.equal((await owner.put('/admin/roles/moderator', { password: 'AdminPass-12345', perms: [...before, 'users.block'] })).status, 200);
      assert.equal((await owner.put('/admin/roles/owner', { password: 'AdminPass-12345', perms: [] })).status, 400, 'права владельца не меняются');
      assert.equal((await owner.put('/admin/roles/moderator', { password: 'AdminPass-12345', perms: [...before, 'users.block', 'roles.assign'] })).data.perms.includes('roles.assign'), false, 'roles.assign нельзя раздать');
      const b = await mod.post(`/admin/users/${vic2.id}/sanction`, { kind: 'ban', duration: '5m', reason: 'тест прав' });
      assert.equal(b.status, 201);
      assert.equal((await mod.post(`/admin/sanctions/${b.data.id}/revoke`, { reason: 'ошибка' })).status, 403, 'снятие — отдельное право');
      assert.equal((await adm.post(`/admin/sanctions/${b.data.id}/revoke`, { reason: 'ошибочный бан' })).status, 200);
      assert.equal((await adm.post(`/admin/sanctions/${b.data.id}/revoke`, { reason: 'ещё раз' })).status, 409);
      await owner.put('/admin/roles/moderator', { password: 'AdminPass-12345', perms: before }); // вернуть как было
      const log = (await owner.get('/admin/audit?event=role_perms_changed')).data.items;
      assert.ok(log.length >= 2 && log[log.length - 1].old && log[log.length - 1].next);
      const roleLog = (await owner.get('/admin/audit?event=admin_role')).data.items.find((x) => x.target === String(mod.id));
      assert.equal(roleLog.old, 'user');
      assert.equal(roleLog.next, 'moderator');
      assert.equal(roleLog.actorName, 'admin');
      assert.equal((await owner.get('/admin/audit/verify')).data.ok, true, 'цепочка журнала цела');
    });

    // ---------------------------------------------------------------- наказания
    await t.test('мьют: нельзя писать, срок истекает сам', async () => {
      const a = await mk('mute1'), b = await mk('mute1b');
      const c = await dm(a, b);
      assert.equal((await send(a, c, [a.id, b.id])).status, 201);
      const s = await adm.post(`/admin/users/${a.id}/sanction`, { kind: 'mute', duration: '1h', reason: 'флуд' });
      assert.equal(s.status, 201);
      const r = await send(a, c, [a.id, b.id]);
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'muted');
      assert.equal(r.data.restriction.reason, 'флуд');
      assert.ok(r.data.restriction.expiresAt);
      assert.equal((await a.get('/auth/me')).data.user.restrictions[0].kind, 'mute');
      assert.equal((await b.get(`/conversations/${c}/messages`)).data.items.length, 1);
      assert.equal((await send(b, c, [a.id, b.id])).status, 201, 'собеседник пишет свободно');
      await srv.db.run('UPDATE sanctions SET expires_at = ? WHERE id = ?', [PAST(), s.data.id]);
      assert.equal((await send(a, c, [a.id, b.id])).status, 201, 'ограничение истекло');
      assert.equal((await a.get('/auth/me')).data.user.restrictions.length, 0);
    });

    await t.test('спам-блокировка: без ссылок и новых чатов, медленный режим', async () => {
      const a = await mk('spamr'), b = await mk('spamr2'), c3 = await mk('spamr3');
      const c = await dm(a, b);
      assert.equal((await adm.post(`/admin/users/${a.id}/sanction`, { kind: 'spam', duration: '24h', reason: 'рассылка' })).status, 201);
      let r = await send(a, c, [a.id, b.id], { lk: true });
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'spam_blocked');
      assert.equal((await send(a, c, [a.id, b.id])).status, 201);
      assert.equal((await send(a, c, [a.id, b.id])).status, 429, 'не чаще раза в 5 секунд');
      r = await a.post('/conversations/dm', { userId: c3.id });
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'spam_blocked');
      assert.equal((await a.post('/conversations/group', { title: 'g', memberIds: [b.id, c3.id] })).status, 403);
      assert.equal((await b.post(`/conversations/${c}/messages`, { mid: rnd(), envelopes: env(b, [a.id, b.id]) })).status, 201);
    });

    await t.test('автоспам: одинаковое в разные чаты — блок; обычный разговор не наказывается', async () => {
      const f = await mk('flood');
      const peers = [await mk('fp1'), await mk('fp2'), await mk('fp3')];
      const convs = [];
      for (const p of peers) convs.push(await dm(f, p));
      const fp = 'abcdef0123456789';
      const codes = [];
      for (const [i, cv] of [convs[0], convs[1], convs[2], convs[0]].entries()) {
        const r = await send(f, cv, [f.id, peers[i % 3 === 3 ? 0 : i % 3].id], { fp });
        codes.push(r.status);
      }
      assert.deepEqual(codes, [201, 201, 201, 403]);
      const act = (await f.get('/auth/me')).data.user.restrictions.find((x) => x.kind === 'spam');
      assert.ok(act && act.reason.includes('одинаков'), 'пользователь видит причину');
      const row = await srv.db.get(`SELECT source, created_by FROM sanctions WHERE user_id = ? AND kind = 'spam'`, [f.id]);
      assert.equal(row.source, 'auto');
      assert.equal(row.created_by, null);
      // 15 минут для первого нарушения
      const left = Date.parse(act.expiresAt) - Date.now();
      assert.ok(left > 10 * 60_000 && left <= 15 * 60_000 + 5000);
      // апелляция на спам-блок из аккаунта
      assert.equal((await f.post('/reports', { category: 'appeal', details: 'Это были мои собственные заметки.' })).status, 201);
      // обычный интенсивный разговор в ОДНОМ чате: ни блоков, ни санкций
      const a = await mk('chatty'), b = await mk('chatty2');
      const c = await dm(a, b);
      for (let i = 0; i < 25; i++) assert.equal((await send(a, c, [a.id, b.id], { fp: 'sameshort12345678' })).status, 201);
      assert.equal((await a.get('/auth/me')).data.user.restrictions.length, 0);
    });

    await t.test('массовое создание чатов новым аккаунтом: притормаживание, затем блок', async () => {
      const f = await mk('massdm');
      const peers = [];
      for (let i = 0; i < 7; i++) peers.push(await mk('md' + i));
      const codes = [];
      for (const p of peers) codes.push((await f.post('/conversations/dm', { userId: p.id })).status);
      assert.deepEqual(codes, [201, 201, 201, 201, 429, 429, 403]);
      assert.ok((await f.get('/auth/me')).data.user.restrictions.some((x) => x.kind === 'spam'));
    });

    await t.test('массовые приглашения в группы ограничиваются', async () => {
      const f = await mk('inviter');
      const ps = [];
      for (let i = 0; i < 4; i++) ps.push(await mk('inv' + i));
      for (const p of ps) await f.post('/contacts', { userId: p.id });
      // порог для нового аккаунта по умолчанию — 10 приглашённых за окно; пробуем создавать группы по 4
      const r = [];
      for (let i = 0; i < 4; i++) r.push((await f.post('/conversations/group', { title: 'g' + i, memberIds: ps.map((p) => p.id) })).status);
      assert.deepEqual(r.slice(0, 2), [201, 201]);
      assert.ok(r[2] === 429 || r[2] === 403);
    });

    await t.test('бан: сессии убиты, вход невозможен, апелляция и снятие', async () => {
      const u = await mk('banned1');
      assert.equal((await mod.post(`/admin/users/${u.id}/sanction`, { kind: 'ban', duration: '7d', reason: 'x' })).status, 403 /* у модератора нет users.block */);
      const ban = await adm.post(`/admin/users/${u.id}/sanction`, { kind: 'ban', duration: '7d', reason: 'мошенничество' });
      assert.equal(ban.status, 201);
      assert.equal((await u.get('/auth/me')).data.user, null, 'сессия завершена');
      const again = new Client(srv);
      const r = await again.login('banned1');
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'banned');
      assert.equal(r.data.ban.reason, 'мошенничество');
      assert.ok(r.data.ban.expiresAt);
      assert.equal((await again.get('/auth/me')).data.user, null, 'повторный вход не даёт сессии');
      // апелляция по логину и паролю
      assert.equal((await again.post('/auth/appeal', { login: 'banned1', password: 'wrong-password-1', text: 'Это ошибка, я ничего не делал.' })).status, 401);
      assert.equal((await again.post('/auth/appeal', { login: 'banned1', password: 'Correct-Horse-9', text: 'коротко' })).status, 400);
      assert.equal((await again.post('/auth/appeal', { login: 'banned1', password: 'Correct-Horse-9', text: 'Это ошибка, я ничего не делал.' })).status, 201);
      assert.equal((await again.post('/auth/appeal', { login: 'banned1', password: 'Correct-Horse-9', text: 'Это ошибка, я ничего не делал.' })).status, 409);
      assert.equal((await new Client(srv).post('/auth/appeal', { login: 'victim', password: 'Correct-Horse-9', text: 'Меня никто не блокировал.' })).status, 400);
      const appeal = (await adm.get('/admin/reports?category=appeal&status=new')).data.items.find((x) => x.reporter === 'banned1');
      assert.ok(appeal);
      // модератор апелляции не решает, поддержка — тем более; администратор — решает
      assert.equal((await mod.post(`/admin/reports/${appeal.id}/status`, { status: 'resolved' })).status, 403);
      assert.equal((await sup.post(`/admin/reports/${appeal.id}/status`, { status: 'resolved' })).status, 403);
      assert.equal((await adm.post(`/admin/reports/${appeal.id}/status`, { status: 'resolved', note: 'ошибочный бан', revoke: true })).status, 200);
      assert.equal((await new Client(srv).login('banned1')).status, 200, 'после снятия вход разрешён');
      const hist = (await adm.get(`/admin/users/${u.id}`)).data.history[0];
      assert.ok(hist.revokedAt);
      // временный бан истекает сам
      const t2 = await mk('banned2');
      const b2 = await adm.post(`/admin/users/${t2.id}/sanction`, { kind: 'ban', duration: '5m', reason: 'тест' });
      assert.equal((await new Client(srv).login('banned2')).status, 403);
      await srv.db.run('UPDATE sanctions SET expires_at = ? WHERE id = ?', [PAST(), b2.data.id]);
      assert.equal((await new Client(srv).login('banned2')).status, 200);
      // нельзя банить владельца и себя
      assert.equal((await adm.post(`/admin/users/${owner.id}/sanction`, { kind: 'ban', duration: '1h', reason: 'тест' })).status, 403);
      assert.equal((await adm.post(`/admin/users/${adm.id}/sanction`, { kind: 'ban', duration: '1h', reason: 'тест' })).status, 403);
      // принудительное завершение сеансов
      const s = await mk('sess1');
      assert.equal((await adm.post(`/admin/users/${s.id}/logout-all`)).status, 200);
      assert.equal((await s.get('/auth/me')).data.user, null);
    });

    // ---------------------------------------------------------------- жалобы и обращения
    await t.test('жалобы: категории, назначение, запрос доказательств, статусы, фильтры', async () => {
      const rep = await mk('reporter1'), bad = await mk('badguy');
      assert.equal((await rep.post('/reports', { category: 'nope', userId: bad.id })).status, 400);
      assert.equal((await rep.post('/reports', { category: 'spam' })).status, 400, 'нужен пользователь');
      assert.equal((await rep.post('/reports', { category: 'group' })).status, 400, 'нужна группа');
      assert.equal((await rep.post('/reports', { category: 'appeal', details: 'Прошу пересмотреть решение.' })).status, 400, 'нет ограничения');
      assert.equal((await rep.post('/reports', { category: 'fraud', userId: bad.id, details: 'Просил деньги', excerpt: 'пришли код' })).status, 201);
      assert.equal((await rep.post('/reports', { category: 'fraud', userId: bad.id })).status, 409);
      const g = (await rep.post('/conversations/group', { title: 'грп', memberIds: [bad.id] })).data.conversation.id;
      assert.equal((await rep.post('/reports', { category: 'group', userId: bad.id, conversationId: g, details: 'нарушает правила' })).status, 201);
      const all = (await mod.get('/admin/reports?status=new')).data.items.filter((x) => x.reporter === 'reporter1');
      assert.equal(all.length, 2);
      assert.equal((await mod.get('/admin/reports?category=fraud')).data.items.every((x) => x.category === 'fraud'), true);
      const r1 = all.find((x) => x.category === 'fraud');
      assert.equal(r1.excerptUnverified, true, 'цитата помечена как непроверяемая');
      // назначение ответственного: только право reports.assign (у модератора нет); назначить можно только сотрудника с reports.handle
      assert.equal((await mod.post(`/admin/reports/${r1.id}/assign`, { userId: mod.id })).status, 403);
      assert.equal((await adm.post(`/admin/reports/${r1.id}/assign`, { userId: sup.id })).status, 400, 'у поддержки нет reports.handle');
      assert.equal((await adm.post(`/admin/reports/${r1.id}/assign`, { userId: vic.id })).status, 400, 'обычный пользователь');
      assert.equal((await adm.post(`/admin/reports/${r1.id}/assign`, { userId: mod.id })).status, 200);
      let d = (await mod.get(`/admin/reports/${r1.id}`)).data;
      assert.equal(d.report.assignee, 'mod1');
      assert.equal(d.report.status, 'reviewing');
      assert.equal((await mod.get('/admin/reports?assigned=me')).data.items.length >= 1, true);
      // запрос дополнительных доказательств
      assert.equal((await sup.post(`/admin/reports/${r1.id}/request-evidence`, { note: 'Пришлите скриншот' })).status, 200, 'поддержка может запросить');
      assert.ok((await rep.get('/notices')).data.items.some((n) => n.kind === 'evidence_request'));
      assert.equal((await mod.post(`/admin/reports/${r1.id}/reply`, { note: 'внутренняя заметка', internal: true })).status, 200);
      assert.equal((await rep.post(`/reports/${r1.id}/evidence`, { text: 'Скриншот переписки: ...' })).status, 200);
      const th = (await rep.get(`/reports/${r1.id}/thread`)).data;
      assert.ok(th.events.some((e) => e.kind === 'evidence_request'));
      assert.ok(th.events.some((e) => e.kind === 'evidence' && e.mine));
      assert.ok(!th.events.some((e) => e.note === 'внутренняя заметка'), 'внутренние заметки скрыты от автора');
      assert.equal((await vic.get(`/reports/${r1.id}/thread`)).status, 404, 'чужое обращение недоступно');
      // решение
      assert.equal((await sup.post(`/admin/reports/${r1.id}/status`, { status: 'resolved' })).status, 403);
      assert.equal((await mod.post(`/admin/reports/${r1.id}/status`, { status: 'bogus' })).status, 400);
      assert.equal((await mod.post(`/admin/reports/${r1.id}/status`, { status: 'resolved', note: 'принято' })).status, 200);
      assert.equal((await rep.post(`/reports/${r1.id}/evidence`, { text: 'ещё' })).status, 409, 'закрытое обращение');
      d = (await mod.get(`/admin/reports/${r1.id}`)).data;
      assert.ok(d.events.length >= 5 && d.events.some((e) => e.kind === 'status:resolved'));
      assert.ok((await rep.get('/notices')).data.items.some((n) => n.kind === 'report_update' && n.data.status === 'resolved'));
      assert.equal((await rep.get('/reports/mine')).data.items.length, 2);
      assert.equal((await mod.get('/admin/reports?status=resolved')).data.items.some((x) => x.id === r1.id), true);
      // модератор не видит содержимое чатов: нет ни одного маршрута, отдающего конверты
      assert.equal((await mod.get(`/admin/conversations/${g}/messages`)).status, 404);
    });

    await t.test('антимошенничество: предупреждение о подозрительном аккаунте', async () => {
      const s = await mk('scammer');
      const rs = [await mk('rr1'), await mk('rr2'), await mk('rr3')];
      assert.equal((await vic.get(`/users/${s.id}`)).data.user.scamWarning, false);
      for (const r of rs) assert.equal((await r.post('/reports', { category: 'fraud', userId: s.id })).status, 201);
      assert.equal((await vic.get(`/users/${s.id}`)).data.user.scamWarning, true);
      assert.equal((await vic.get('/users/search?q=scammer')).data.items[0].scamWarning, true);
      assert.equal((await vic.get(`/users/${vic2.id}`)).data.user.scamWarning, false);
    });

    // ---------------------------------------------------------------- новости
    await t.test('новости: черновики, планирование, закрепление, важные, прочитано, картинка', async () => {
      const u = await mk('reader'), u2 = await mk('reader2');
      assert.equal((await adm.get('/admin/news')).status, 200);
      assert.equal((await mod.get('/admin/news')).status, 403);
      assert.equal((await u.get('/admin/news')).status, 403);
      assert.equal((await adm.post('/admin/news', { title: 'ab', body: 'x' })).status, 400);
      assert.equal((await adm.post('/admin/news', { title: 'Привет', body: 'Текст', category: 'bogus' })).status, 400);
      const draft = (await adm.post('/admin/news', { title: 'Черновик', body: 'Секретный черновик', category: 'updates', status: 'draft' })).data.post;
      assert.equal(draft.state, 'draft');
      assert.equal((await u.get('/news')).data.items.length, 0, 'черновик не виден');
      assert.equal((await u.get(`/news/${draft.id}`)).status, 404);
      // запланированная
      const future = new Date(Date.now() + 3600_000).toISOString();
      const sch = (await adm.post('/admin/news', { title: 'Скоро', body: 'Запланировано', category: 'news', status: 'published', publishAt: future })).data.post;
      assert.equal(sch.state, 'scheduled');
      assert.equal((await u.get('/news')).data.items.length, 0);
      // опубликованная + закреплённая + важная
      const pub = (await adm.post('/admin/news', { title: 'Обычная', body: 'Обновление мессенджера', category: 'updates', status: 'published' })).data.post;
      const imp = (await adm.post('/admin/news', { title: 'Важно!', body: 'Плановые работы', category: 'important', status: 'published', important: true, pinned: true })).data.post;
      let list = (await u.get('/news')).data;
      assert.equal(list.channel, 'GameVault News');
      assert.deepEqual(list.items.map((x) => x.title), ['Важно!', 'Обычная'], 'закреплённая выше');
      assert.equal(list.unread, 2);
      // уведомление о важном объявлении — всем (один раз)
      assert.equal((await u.get('/notices')).data.items.filter((n) => n.kind === 'news').length, 1);
      assert.equal((await u2.get('/notices')).data.items.filter((n) => n.kind === 'news').length, 1);
      await adm.put(`/admin/news/${imp.id}`, { title: 'Важно! (правка)' });
      await tick();
      assert.equal((await u.get('/notices')).data.items.filter((n) => n.kind === 'news').length, 1, 'повторно не рассылается');
      // прочитано
      assert.equal((await u.post(`/news/${pub.id}/read`)).status, 200);
      assert.equal((await u.get(`/news/${pub.id}`)).data.post.read, true);
      assert.equal((await u.get('/news')).data.unread, 1);
      assert.equal((await u2.get('/news')).data.unread, 2, 'прочитанность — у каждого своя');
      assert.equal((await u.post('/news/read-all')).status, 200);
      assert.equal((await u.get('/news/unread-count')).data.unread, 0);
      assert.equal((await u.get(`/news/${imp.id}`)).data.post.body, 'Плановые работы');
      // наступило время запланированной: публикуется без вмешательства
      await srv.db.run('UPDATE news_posts SET publish_at = ? WHERE id = ?', [PAST(), sch.id]);
      assert.ok((await u.get('/news')).data.items.some((x) => x.id === sch.id));
      // категории
      assert.deepEqual((await u.get('/news?category=updates')).data.items.map((x) => x.id), [pub.id]);
      // картинка
      assert.equal((await adm.put(`/admin/news/${pub.id}/image`, Buffer.from('not an image'), { raw: true })).status, 400);
      const up = await adm.put(`/admin/news/${pub.id}/image`, png, { raw: true });
      assert.equal(up.status, 200);
      assert.ok(up.data.post.imageUrl);
      const img = await u.get(`/news/${pub.id}/image`);
      assert.equal(img.status, 200);
      assert.equal(img.headers.get('content-type'), 'image/png');
      assert.equal((await u.put(`/admin/news/${pub.id}/image`, png, { raw: true })).status, 403);
      // правка и удаление
      assert.equal((await adm.put(`/admin/news/${pub.id}`, { status: 'draft' })).data.post.state, 'draft');
      assert.equal((await u.get(`/news/${pub.id}`)).status, 404);
      assert.equal((await adm.del(`/admin/news/${pub.id}`)).status, 200);
      assert.equal((await adm.del(`/admin/news/${pub.id}`)).status, 404);
      assert.ok((await owner.get('/admin/audit?event=news_create')).data.items.length >= 4);
    });

    // ---------------------------------------------------------------- безопасность
    await t.test('2FA: включение, вход с кодом, защита от повтора, резервные коды', async () => {
      const u = await mk('twofa');
      assert.equal((await u.post('/me/2fa/setup', { password: 'wrong-password-1' })).status, 400);
      const setup = await u.post('/me/2fa/setup', { password: 'Correct-Horse-9' });
      assert.equal(setup.status, 200);
      assert.match(setup.data.otpauth, /^otpauth:\/\/totp\//);
      const stored = await srv.db.get('SELECT totp_secret FROM users WHERE id = ?', [u.id]);
      assert.ok(!stored.totp_secret.includes(setup.data.secret), 'секрет в БД зашифрован');
      assert.equal((await u.post('/me/2fa/enable', { code: '000000' })).status, 400);
      const step = Math.floor(Date.now() / 30000);
      const en = await u.post('/me/2fa/enable', { code: hotp(setup.data.secret, step) });
      assert.equal(en.status, 200);
      assert.equal(en.data.recoveryCodes.length, 10);
      assert.equal(en.data.user.totpEnabled, true);
      const codes = (await srv.db.get('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?', [u.id])).n;
      assert.equal(Number(codes), 10);
      assert.ok(!JSON.stringify(await srv.db.all('SELECT code_hash FROM recovery_codes WHERE user_id = ?', [u.id])).includes(en.data.recoveryCodes[0]), 'коды хранятся хешами');
      // вход
      let c = new Client(srv);
      let r = await c.login('twofa');
      assert.equal(r.status, 401);
      assert.equal(r.data.code, 'totp_required');
      assert.equal((await c.get('/auth/me')).data.user, null);
      assert.equal((await c.login('twofa', 'Correct-Horse-9', { code: hotp(setup.data.secret, step) })).status, 401, 'код, использованный при включении, повторно не принимается');
      assert.equal((await c.login('twofa', 'wrong-password-1', { code: hotp(setup.data.secret, step + 1) })).status, 401, 'без пароля код не поможет');
      r = await c.login('twofa', 'Correct-Horse-9', { code: hotp(setup.data.secret, step + 1) });
      assert.equal(r.status, 200);
      const c2 = new Client(srv);
      assert.equal((await c2.login('twofa', 'Correct-Horse-9', { code: hotp(setup.data.secret, step + 1) })).status, 401, 'тот же код дважды — нельзя');
      // резервный код: один раз
      const rc = en.data.recoveryCodes;
      assert.equal((await c2.login('twofa', 'Correct-Horse-9', { code: rc[0] })).status, 200);
      assert.equal((await new Client(srv).login('twofa', 'Correct-Horse-9', { code: rc[0] })).status, 401);
      assert.equal((await c.get('/me/2fa')).data.recoveryLeft, 9);
      // отключение: пароль + код
      assert.equal((await c.post('/me/2fa/disable', { password: 'Correct-Horse-9', code: '111111' })).status, 400);
      assert.equal((await c.post('/me/2fa/disable', { password: 'Correct-Horse-9', code: rc[1] })).status, 200);
      assert.equal((await new Client(srv).login('twofa')).status, 200);
      assert.equal(Number((await srv.db.get('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?', [u.id])).n), 0);
    });

    await t.test('новое устройство: уведомление; завершение остальных сеансов; список устройств', async () => {
      const a = await mk('devuser');
      assert.equal((await a.get('/notices')).data.items.filter((n) => n.kind === 'new_device').length, 0, 'первое устройство — без тревоги');
      const b = new Client(srv);
      assert.equal((await b.login('devuser')).status, 200);
      const n = (await a.get('/notices')).data.items.filter((x) => x.kind === 'new_device');
      assert.equal(n.length, 1);
      assert.ok(n[0].data.label);
      assert.equal((await a.login('devuser')).status, 200, 'то же устройство (cookie) — без повторного уведомления');
      assert.equal((await a.get('/notices')).data.items.filter((x) => x.kind === 'new_device').length, 1);
      assert.equal((await a.get('/me/devices')).data.items.length, 2);
      assert.ok((await a.get('/auth/sessions')).data.items.length >= 2);
      const ended = await b.post('/me/sessions/end-others');
      assert.ok(ended.data.ended >= 1);
      assert.equal((await a.get('/auth/me')).data.user, null);
      assert.ok((await b.get('/auth/me')).data.user, 'текущий сеанс остался');
      assert.equal((await b.get('/auth/sessions')).data.items.length, 1);
    });

    await t.test('скрытие из поиска, приватность профиля, кто может писать, кастомный статус', async () => {
      const h = await mk('hiddenuser'), seer = await mk('seer');
      assert.equal((await seer.get('/users/search?q=hidden')).data.items.length, 1);
      assert.equal((await h.patch('/me/privacy', { hiddenFromSearch: true })).data.user.hiddenFromSearch, true);
      assert.equal((await seer.get('/users/search?q=hidden')).data.items.length, 0, 'скрыт из поиска');
      assert.equal((await seer.get('/users/search?q=hiddenuser')).data.items.length, 1, 'точный @username находится');
      // профиль и статус
      await h.patch('/me/profile', { displayName: 'Hidden', bio: 'моё био', statusText: 'на связи', statusEmoji: '🎮' });
      let p = (await seer.get(`/users/${h.id}`)).data.user;
      assert.equal(p.bio, 'моё био');
      assert.equal(p.statusEmoji, '🎮');
      await h.patch('/me/privacy', { profile: 'contacts' });
      p = (await seer.get(`/users/${h.id}`)).data.user;
      assert.equal(p.bio, '');
      assert.equal(p.statusText, '');
      assert.equal(p.statusEmoji, '');
      await h.post('/contacts', { userId: seer.id }); // контакт у владельца профиля → видит
      p = (await seer.get(`/users/${h.id}`)).data.user;
      assert.equal(p.bio, 'моё био');
      assert.equal((await h.patch('/me/privacy', { profile: 'bogus' })).status, 400);
      // запрет сообщений от незнакомых
      const stranger = await mk('stranger');
      await h.patch('/me/privacy', { message: 'contacts' });
      assert.equal((await stranger.post('/conversations/dm', { userId: h.id })).status, 403);
      assert.equal((await seer.post('/conversations/dm', { userId: h.id })).status, 201, 'контакт может писать');
    });

    await t.test('Ghost Mode и Privacy Score', async () => {
      const g = await mk('ghosty'), o = await mk('onlooker');
      await g.patch('/me/privacy', { lastSeen: 'contacts', message: 'everyone' });
      const s0 = (await g.get('/me/privacy-score')).data;
      assert.ok(s0.score < 50 && s0.level === 'low');
      assert.ok(s0.checks.find((c) => c.id === 'twofa' && !c.ok));
      const on = (await g.post('/me/ghost', { enabled: true })).data.user;
      assert.equal(on.ghostMode, true);
      assert.equal(on.presenceMode, 'invisible');
      assert.equal(on.privacy.lastSeen, 'nobody');
      assert.equal(on.privacy.message, 'contacts');
      assert.equal(on.hiddenFromSearch, true);
      assert.equal(on.privacy.receipts, false);
      const s1 = (await g.get('/me/privacy-score')).data;
      assert.ok(s1.score > s0.score);
      assert.equal((await o.get('/users/search?q=ghosty')).data.items.length, 1, 'точное имя находится');
      assert.equal((await o.get('/users/search?q=ghos')).data.items.length, 0);
      // повторное включение ничего не ломает и не затирает сохранённое
      await g.post('/me/ghost', { enabled: true });
      const off = (await g.post('/me/ghost', { enabled: false })).data.user;
      assert.equal(off.ghostMode, false);
      assert.equal(off.presenceMode, 'online');
      assert.equal(off.privacy.lastSeen, 'contacts', 'прежние настройки восстановлены');
      assert.equal(off.privacy.message, 'everyone');
      assert.equal(off.privacy.receipts, true);
      assert.equal(off.hiddenFromSearch, false);
    });

    await t.test('язык: выбор при регистрации, сохранение, язык писем', async () => {
      const u = await mk('ukuser', { lang: 'uk' });
      assert.equal((await u.get('/auth/me')).data.user.lang, 'uk');
      assert.equal((await mk('xxlang', { lang: 'xx' })).get ? true : true, true);
      assert.equal((await srv.db.get(`SELECT lang FROM users WHERE username = 'xxlang'`)).lang, 'ru', 'неизвестный язык → ru');
      assert.equal((await u.patch('/me/lang', { lang: 'xx' })).status, 400);
      assert.equal((await u.patch('/me/lang', { lang: 'en' })).data.user.lang, 'en');
      assert.equal((await u.post('/auth/logout')).status, 200);
      const again = new Client(srv);
      assert.equal((await again.login('ukuser')).data.user.lang, 'en', 'язык запомнен после повторного входа');
    });

    // ---------------------------------------------------------------- «уникальные» возможности
    await t.test('папки чатов и темы', async () => {
      const a = await mk('folda'), b = await mk('foldb'), c = await mk('foldc');
      const ab = await dm(a, b), bc = await dm(b, c);
      assert.equal((await a.post('/folders', { name: '' })).status, 400);
      const f = (await a.post('/folders', { name: 'Работа', chatIds: [ab, bc] })).data;
      const mine = f.items[0];
      assert.deepEqual(mine.chatIds, [ab], 'чужой чат в папку не попадает');
      assert.equal((await b.get('/folders')).data.items.length, 0, 'папки личные');
      assert.equal((await b.patch(`/folders/${mine.id}`, { name: 'x' })).status, 404);
      assert.equal((await a.patch(`/folders/${mine.id}`, { name: 'Игры', chatIds: [] })).data.items[0].name, 'Игры');
      assert.deepEqual((await a.get('/folders')).data.items[0].chatIds, []);
      assert.equal((await a.del(`/folders/${mine.id}`)).data.items.length, 0);
      // темы — личные
      assert.equal((await a.put(`/conversations/${ab}/theme`, { theme: 'neon' })).status, 400);
      assert.equal((await a.put(`/conversations/${ab}/theme`, { theme: 'ocean' })).data.theme, 'ocean');
      assert.equal((await a.get(`/conversations/${ab}`)).data.conversation.me.theme, 'ocean');
      assert.equal((await b.get(`/conversations/${ab}`)).data.conversation.me.theme, null);
      assert.equal((await c.put(`/conversations/${ab}/theme`, { theme: 'ocean' })).status, 404);
    });

    await t.test('временный чат: автоудаление по таймеру', async () => {
      const a = await mk('ttla'), b = await mk('ttlb'), c = await mk('ttlc');
      const cv = await dm(a, b);
      assert.equal((await a.put(`/conversations/${cv}/ttl`, { seconds: 123 })).status, 400);
      assert.equal((await c.put(`/conversations/${cv}/ttl`, { seconds: 3600 })).status, 404);
      assert.equal((await a.put(`/conversations/${cv}/ttl`, { seconds: 3600 })).data.ttlSeconds, 3600);
      assert.equal((await b.get(`/conversations/${cv}`)).data.conversation.ttlSeconds, 3600);
      const m1 = (await send(a, cv, [a.id, b.id])).data;
      const m2 = (await send(b, cv, [a.id, b.id])).data;
      await srv.db.run('UPDATE messages SET created_at = ? WHERE id = ?', [PAST(), m1.id]);
      await tick();
      const left = (await a.get(`/conversations/${cv}/messages`)).data.items;
      assert.deepEqual(left.map((x) => x.id), [m2.id], 'старое удалено, свежее осталось');
      assert.equal(Number((await srv.db.get('SELECT COUNT(*) AS n FROM message_envelopes WHERE message_id = ?', [m1.id])).n), 0, 'конверты удалены');
      // выключение
      assert.equal((await a.put(`/conversations/${cv}/ttl`, { seconds: null })).data.ttlSeconds, null);
      // в группе — только админы
      const grp = (await a.post('/conversations/group', { title: 'g', memberIds: [b.id] })).data.conversation.id;
      assert.equal((await b.put(`/conversations/${grp}/ttl`, { seconds: 3600 })).status, 403);
      assert.equal((await a.put(`/conversations/${grp}/ttl`, { seconds: 86400 })).status, 200);
    });

    await t.test('отложенные сообщения: отправка по расписанию, проверка при отправке', async () => {
      const a = await mk('scha'), b = await mk('schb'), c = await mk('schc');
      const cv = await dm(a, b);
      const at = new Date(Date.now() + 60_000).toISOString();
      assert.equal((await a.post(`/conversations/${cv}/scheduled`, { mid: rnd(), sendAt: new Date(Date.now() - 1000).toISOString(), envelopes: env(a, [a.id, b.id]) })).status, 400, 'время в прошлом');
      assert.equal((await a.post(`/conversations/${cv}/scheduled`, { mid: rnd(), sendAt: at, envelopes: env(a, [a.id]) })).status, 409, 'нужны конверты для всех участников');
      assert.equal((await c.post(`/conversations/${cv}/scheduled`, { mid: rnd(), sendAt: at, envelopes: env(c, [a.id, b.id]) })).status, 404);
      const mid = rnd();
      const ok = await a.post(`/conversations/${cv}/scheduled`, { mid, sendAt: at, envelopes: env(a, [a.id, b.id]) });
      assert.equal(ok.status, 201);
      const lst = (await a.get('/scheduled')).data.items;
      assert.equal(lst.length, 1);
      assert.ok(lst[0].envelope && lst[0].envelope.rk === keys[a.id], 'автор получает свой конверт, чтобы увидеть текст');
      assert.equal((await b.get('/scheduled')).data.items.length, 0);
      await tick();
      assert.equal((await b.get(`/conversations/${cv}/messages`)).data.items.length, 0, 'раньше срока не отправляется');
      await srv.db.run('UPDATE scheduled_messages SET send_at = ? WHERE id = ?', [PAST(), ok.data.id]);
      await tick();
      const got = (await b.get(`/conversations/${cv}/messages`)).data.items;
      assert.equal(got.length, 1);
      assert.equal(got[0].mid, mid);
      assert.equal(got[0].senderId, a.id);
      assert.equal((await a.get('/scheduled')).data.items.length, 0);
      await tick();
      assert.equal((await b.get(`/conversations/${cv}/messages`)).data.items.length, 1, 'повторно не отправляется');
      // отмена
      const x = await a.post(`/conversations/${cv}/scheduled`, { mid: rnd(), sendAt: at, envelopes: env(a, [a.id, b.id]) });
      assert.equal((await a.del(`/scheduled/${x.data.id}`)).status, 200);
      assert.equal((await b.del(`/scheduled/${x.data.id}`)).status, 404);
      // состав участников изменился → отправка отклоняется, автор получает уведомление
      const grp = (await a.post('/conversations/group', { title: 'g', memberIds: [b.id] })).data.conversation.id;
      const y = await a.post(`/conversations/${grp}/scheduled`, { mid: rnd(), sendAt: at, envelopes: env(a, [a.id, b.id]) });
      assert.equal(y.status, 201);
      assert.equal((await a.post(`/conversations/${grp}/members`, { userIds: [c.id] })).status, 201);
      await srv.db.run('UPDATE scheduled_messages SET send_at = ? WHERE id = ?', [PAST(), y.data.id]);
      await tick();
      const f = (await a.get('/scheduled')).data.items[0];
      assert.equal(f.status, 'failed');
      assert.equal(f.error, 'members_changed');
      assert.ok((await a.get('/notices')).data.items.some((n) => n.kind === 'scheduled_failed'));
      // под мьютом отправка не проходит
      const z = await a.post(`/conversations/${cv}/scheduled`, { mid: rnd(), sendAt: at, envelopes: env(a, [a.id, b.id]) });
      await adm.post(`/admin/users/${a.id}/sanction`, { kind: 'mute', duration: '1h', reason: 'тест' });
      await srv.db.run('UPDATE scheduled_messages SET send_at = ? WHERE id = ?', [PAST(), z.data.id]);
      await tick();
      assert.equal((await b.get(`/conversations/${cv}/messages`)).data.items.length, 1, 'под мьютом отложенное не уходит');
    });

    await t.test('напоминания о сообщениях', async () => {
      const a = await mk('rema'), b = await mk('remb'), c = await mk('remc');
      const cv = await dm(a, b);
      const m = (await send(b, cv, [a.id, b.id])).data;
      const at = new Date(Date.now() + 60_000).toISOString();
      assert.equal((await a.post(`/conversations/${cv}/messages/${m.id}/remind`, { remindAt: new Date(Date.now() - 1000).toISOString() })).status, 400);
      assert.equal((await c.post(`/conversations/${cv}/messages/${m.id}/remind`, { remindAt: at })).status, 404);
      assert.equal((await a.post(`/conversations/${cv}/messages/99999/remind`, { remindAt: at })).status, 404);
      const r = await a.post(`/conversations/${cv}/messages/${m.id}/remind`, { remindAt: at });
      assert.equal(r.status, 201);
      assert.equal((await a.get('/reminders')).data.items.length, 1);
      assert.equal((await b.get('/reminders')).data.items.length, 0);
      await tick();
      assert.ok(!(await a.get('/notices')).data.items.some((n) => n.kind === 'reminder'));
      await srv.db.run('UPDATE reminders SET remind_at = ? WHERE id = ?', [PAST(), r.data.id]);
      await tick();
      const n = (await a.get('/notices')).data.items.find((x) => x.kind === 'reminder');
      assert.ok(n);
      assert.equal(n.data.messageId, m.id);
      assert.ok((await a.get('/reminders')).data.items[0].firedAt);
      await tick();
      assert.equal((await a.get('/notices')).data.items.filter((x) => x.kind === 'reminder').length, 1, 'одно напоминание — одно уведомление');
      // удалённое сообщение — напоминание исчезает
      const r2 = await a.post(`/conversations/${cv}/messages/${m.id}/remind`, { remindAt: at });
      assert.equal((await b.del(`/conversations/${cv}/messages/${m.id}`)).status, 200);
      assert.equal((await a.del(`/reminders/${r2.data.id}`)).status, 404);
    });

    await t.test('опросы в группах: служебные (зашифрованные) сообщения проходят как обычные', async () => {
      const a = await mk('polla'), b = await mk('pollb');
      const g = (await a.post('/conversations/group', { title: 'опрос', memberIds: [b.id] })).data.conversation.id;
      const poll = await send(a, g, [a.id, b.id], { kind: 'c' });
      assert.equal(poll.status, 201);
      assert.equal((await send(b, g, [a.id, b.id], { kind: 'c' })).status, 201, 'голос — тоже сообщение');
      const items = (await a.get(`/conversations/${g}/messages`)).data.items;
      assert.equal(items.filter((x) => x.kind === 'c').length, 2);
      assert.ok(items.every((x) => x.envelope && !JSON.stringify(x).includes('вариант')), 'на сервере только шифртекст');
    });

    // ---------------------------------------------------------------- журнал и общая безопасность
    await t.test('журнал: цепочка хешей ловит подделку; изменяющих маршрутов нет', async () => {
      assert.equal((await owner.get('/admin/audit/verify')).data.ok, true);
      for (const [m, p] of [['put', '/admin/audit/1'], ['del', '/admin/audit/1'], ['post', '/admin/audit'], ['del', '/admin/audit']]) {
        assert.ok([404, 405].includes((await owner[m](p, m === 'del' ? undefined : {})).status), `${m} ${p} не существует`);
      }
      const first = await srv.db.get('SELECT id FROM audit_log WHERE hash IS NOT NULL AND event = ? ORDER BY id LIMIT 1', ['admin_role']);
      await srv.db.run(`UPDATE audit_log SET reason = 'подделка' WHERE id = ?`, [first.id]);
      const v = (await owner.get('/admin/audit/verify')).data;
      assert.equal(v.ok, false);
      assert.equal(v.brokenAt, first.id);
      const page = (await owner.get('/admin/audit?actor=' + owner.id)).data;
      assert.ok(page.items.length > 0 && page.items.every((x) => x.actor === owner.id));
    });

    await t.test('миграции: 002 применена, роли переведены, права по умолчанию на месте', async () => {
      const m = await srv.db.all(`SELECT id FROM migrations ORDER BY id`).catch(() => null);
      if (m) assert.ok(m.some((x) => x.id === '002_features'));
      assert.equal((await srv.db.get(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`)).n, 0, 'роли admin больше нет');
      assert.ok(Number((await srv.db.get(`SELECT COUNT(*) AS n FROM role_permissions`)).n) > 10);
      assert.equal(Number((await srv.db.get(`SELECT COUNT(*) AS n FROM users WHERE role = 'owner'`)).n), 1);
    });
  });
}
