import { HttpError, bad, nowIso } from './util.js';

/**
 * Верификация GVVOF («GameVault Verified & Official Fellowship» — наше рабочее название знака; расшифровку можно изменить).
 * Три вида, у каждого свой значок и своя схема жалоб/наказаний:
 *   developer — выдаёт только владелец (он же разработчик). Жалобы видит только владелец; администраторы такой аккаунт не трогают.
 *   team      — «от команды администрации». Выдают администраторы с правом verify.grant и владелец. Жалобы видят администраторы и владелец; наказать может только владелец.
 *   community — по заявке через бота @Verification, решение принимает владелец (или тот, у кого есть право verify.review). Жалобы идут лично владельцу.
 * Верификация — знак доверия, а не гарантия: GameVault не отвечает за действия верифицированных пользователей.
 */
export const VKINDS = ['developer', 'team', 'community'];
export const VERIFY_SETTINGS = { search_boost: 1, spam_immunity: 1, trust_label: 1, apply_enabled: 1 };
const KEY = (k) => 'verify_' + k;
/** Куда направляется жалоба на аккаунт с данным видом верификации. */
export const ROUTE_OF = { developer: 'owner', community: 'owner', team: 'admin' };

export function createVerify({ db, hub, audit, rbac }) {
  async function settings() {
    const rows = await db.all(`SELECT key, value FROM economy_settings WHERE key LIKE 'verify\\_%' ESCAPE '\\'`);
    const out = { ...VERIFY_SETTINGS };
    for (const r of rows) { const k = r.key.slice(7); if (k in VERIFY_SETTINGS) out[k] = Number(r.value); }
    return out;
  }
  async function setSetting(actor, key, value) {
    if (!(key in VERIFY_SETTINGS)) throw bad('Неизвестная настройка.');
    const n = value ? 1 : 0;
    const now = nowIso();
    const u = await db.run('UPDATE economy_settings SET value = ?, updated_at = ? WHERE key = ?', [String(n), now, KEY(key)]);
    if (!u.changes) await db.run('INSERT INTO economy_settings (key, value, updated_at) VALUES (?, ?, ?)', [KEY(key), String(n), now]);
    await audit({ actor: actor.id, event: 'verify.setting', target: key, next: String(n) });
    return n;
  }
  const kindOf = async (userId) => (await db.get('SELECT kind FROM verifications WHERE user_id = ?', [userId]))?.kind || null;

  /** Кто какой вид может выдавать: developer — только владелец; team/community — владелец или право verify.grant. */
  async function canGrant(actor, kind) {
    if (!VKINDS.includes(kind)) return false;
    if (actor.role === 'owner') return true;
    if (kind === 'developer') return false;
    return rbac.can(actor.role, 'verify.grant');
  }
  async function grant(actor, userId, kind, note = null) {
    if (!(await canGrant(actor, kind))) throw new HttpError(403, kind === 'developer' ? 'Верификацию от разработчика выдаёт только владелец.' : 'Недостаточно прав для выдачи верификации.');
    const u = await db.get(`SELECT id, role FROM users WHERE id = ? AND status = 'active'`, [userId]);
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    const cur = await kindOf(userId);
    // перезаписать верификацию более высокого вида (например, developer) может только владелец
    if (cur === 'developer' && actor.role !== 'owner') throw new HttpError(403, 'Этот аккаунт верифицирован разработчиком — менять верификацию может только владелец.');
    if (cur === 'team' && actor.role !== 'owner' && kind !== 'team') throw new HttpError(403, 'Менять верификацию «от команды» может только владелец.');
    const now = nowIso();
    await db.tx(async (t) => {
      await t.run('DELETE FROM verifications WHERE user_id = ?', [userId]);
      await t.run('INSERT INTO verifications (user_id, kind, granted_by, note, granted_at) VALUES (?, ?, ?, ?, ?)', [userId, kind, actor.id, note ? String(note).slice(0, 200) : null, now]);
      await t.run('DELETE FROM verification_removed WHERE user_id = ?', [userId]);
    });
    await audit({ actor: actor.id, event: 'verify.grant', target: userId, old: cur, next: kind, reason: note });
    hub.emit([userId], { t: 'refresh_me' });
    return { userId, kind };
  }
  async function revoke(actor, userId, reason) {
    const cur = await kindOf(userId);
    if (!cur) throw new HttpError(404, 'У аккаунта нет верификации.');
    if (actor.role !== 'owner') {
      if (cur === 'developer' || cur === 'team') throw new HttpError(403, 'Снять эту верификацию может только владелец.');
      if (!(await rbac.can(actor.role, 'verify.grant'))) throw new HttpError(403, 'Недостаточно прав.');
    }
    await db.run('DELETE FROM verifications WHERE user_id = ?', [userId]);
    await audit({ actor: actor.id, event: 'verify.revoke', target: userId, old: cur, reason });
    hub.emit([userId], { t: 'refresh_me' });
  }
  /** Можно ли актору применять наказания/служебные действия к аккаунту (поверх обычных правил рангов). */
  async function assertTouchable(actor, userId) {
    const k = await kindOf(userId);
    if (!k) return;
    if (k === 'developer' && actor.role !== 'owner') throw new HttpError(403, 'Аккаунт верифицирован разработчиком — администрация не может его наказывать.');
    if (k === 'team' && actor.role !== 'owner') throw new HttpError(403, 'Аккаунт верифицирован командой администрации — наказание может вынести только владелец.');
  }
  const routeFor = async (reportedId) => (reportedId ? ROUTE_OF[await kindOf(reportedId)] || null : null);
  /** SQL-фильтр видимых жалоб по роли. */
  const routeFilter = (role) => (role === 'owner' ? '' : role === 'administrator' ? `(p.route IS NULL OR p.route = 'admin')` : 'p.route IS NULL');
  const canSeeRoute = (role, route) => !route || role === 'owner' || (route === 'admin' && role === 'administrator');

  // ---------- заявки ----------
  async function apply(userId, body) {
    const s = await settings();
    if (!s.apply_enabled) throw new HttpError(503, 'Приём заявок на верификацию временно закрыт.');
    body = String(body || '').trim();
    if (body.length < 20 || body.length > 600) throw bad('Расскажите о себе и о том, чем вы известны: от 20 до 600 символов.', 'body');
    if (await kindOf(userId)) throw new HttpError(409, 'Ваш аккаунт уже верифицирован.');
    const rm = await db.get('SELECT 1 AS x FROM verification_removed WHERE user_id = ?', [userId]);
    if (rm) throw new HttpError(403, 'Вы навсегда отказались от верификации. Повторно её может выдать только владелец.');
    const u = await db.get('SELECT created_at FROM users WHERE id = ?', [userId]);
    if (Date.now() - Date.parse(u.created_at) < 3 * 86400_000) throw new HttpError(403, 'Подать заявку можно, когда аккаунту больше 3 дней.');
    const last = await db.get(`SELECT decided_at FROM verification_requests WHERE user_id = ? AND status = 'rejected' ORDER BY id DESC LIMIT 1`, [userId]);
    if (last && Date.now() - Date.parse(last.decided_at) < 7 * 86400_000) throw new HttpError(429, 'После отказа повторную заявку можно подать через 7 дней.');
    try { await db.run(`INSERT INTO verification_requests (user_id, body, status, created_at) VALUES (?, ?, 'pending', ?)`, [userId, body, nowIso()]); }
    catch { throw new HttpError(409, 'Ваша заявка уже на рассмотрении.'); }
    const owners = (await db.all(`SELECT id FROM users WHERE role = 'owner' AND status = 'active'`)).map((x) => x.id);
    hub.emit(owners, { t: 'verify_request' });
    return { ok: true };
  }
  async function requests(status = 'pending') {
    const rows = await db.all(`SELECT q.*, u.username, u.display_name, u.created_at AS user_since FROM verification_requests q JOIN users u ON u.id = q.user_id WHERE q.status = ? ORDER BY q.id DESC LIMIT 100`, [status]);
    return rows.map((q) => ({ id: Number(q.id), userId: Number(q.user_id), username: q.username, displayName: q.display_name, body: q.body, status: q.status, at: q.created_at, userSince: q.user_since, note: q.decision_note }));
  }
  async function decide(actor, id, approve, note) {
    const q = await db.get('SELECT * FROM verification_requests WHERE id = ?', [id]);
    if (!q) throw new HttpError(404, 'Заявка не найдена.');
    const claim = await db.run(`UPDATE verification_requests SET status = ?, decided_by = ?, decision_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'`, [approve ? 'approved' : 'rejected', actor.id, note ? String(note).slice(0, 200) : null, nowIso(), id]);
    if (!claim.changes) throw new HttpError(409, 'Заявка уже рассмотрена.');
    if (approve) {
      await db.tx(async (t) => {
        await t.run('DELETE FROM verifications WHERE user_id = ?', [q.user_id]);
        await t.run('INSERT INTO verifications (user_id, kind, granted_by, note, granted_at) VALUES (?, ?, ?, ?, ?)', [q.user_id, 'community', actor.id, 'по заявке', nowIso()]);
      });
    }
    await audit({ actor: actor.id, event: approve ? 'verify.request.approve' : 'verify.request.reject', target: q.user_id, reason: note });
    hub.emit([Number(q.user_id)], { t: 'refresh_me', note: approve ? 'verified' : 'verify_rejected' });
  }
  async function removeOwn(userId) {
    const cur = await kindOf(userId);
    if (!cur) throw new HttpError(404, 'У вас нет верификации.');
    await db.tx(async (t) => {
      await t.run('DELETE FROM verifications WHERE user_id = ?', [userId]);
      await t.run('INSERT INTO verification_removed (user_id, removed_at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING', [userId, nowIso()]);
    });
    await audit({ actor: userId, event: 'verify.remove_own', target: userId, old: cur });
    hub.emit([userId], { t: 'refresh_me' });
  }
  async function list() {
    const rows = await db.all(`SELECT v.*, u.username, u.display_name FROM verifications v JOIN users u ON u.id = v.user_id ORDER BY v.granted_at DESC LIMIT 300`);
    return rows.map((x) => ({ userId: Number(x.user_id), kind: x.kind, username: x.username, displayName: x.display_name, grantedBy: x.granted_by, note: x.note, at: x.granted_at }));
  }
  /** Информация для интерфейса бота «Моя верификация». */
  async function mine(userId) {
    const v = await db.get('SELECT kind, granted_at FROM verifications WHERE user_id = ?', [userId]);
    const pend = await db.get(`SELECT id, created_at FROM verification_requests WHERE user_id = ? AND status = 'pending'`, [userId]);
    const last = await db.get(`SELECT status, decision_note, decided_at FROM verification_requests WHERE user_id = ? AND status != 'pending' ORDER BY id DESC LIMIT 1`, [userId]);
    const s = await settings();
    return { verified: v?.kind || null, since: v?.granted_at || null, pending: pend ? { id: Number(pend.id), at: pend.created_at } : null, last: last ? { status: last.status, note: last.decision_note, at: last.decided_at } : null, settings: s };
  }
  /** Жалоба на верифицированный аккаунт из бота — идёт по схеме вида верификации. */
  async function complain(reporterId, username, text) {
    const name = String(username || '').trim().replace(/^@/, '').toLowerCase();
    const u = await db.get(`SELECT id FROM users WHERE username_lc = ? AND status = 'active'`, [name]);
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    if (u.id === reporterId) throw bad('Нельзя пожаловаться на себя.');
    const kind = await kindOf(u.id);
    if (!kind) throw bad('У этого аккаунта нет верификации. Для обычных жалоб используйте кнопку «Пожаловаться» в профиле.');
    text = String(text || '').trim();
    if (text.length < 10 || text.length > 1000) throw bad('Опишите жалобу: от 10 до 1000 символов.', 'text');
    const dup = await db.get(`SELECT id FROM reports WHERE reporter_id = ? AND reported_id = ? AND category = 'verified' AND status IN ('new', 'reviewing')`, [reporterId, u.id]);
    if (dup) throw new HttpError(409, 'Ваша жалоба на этот аккаунт уже рассматривается.');
    const now = nowIso();
    const route = ROUTE_OF[kind];
    const row = await db.get(`INSERT INTO reports (reporter_id, reported_id, reason, category, details, status, route, created_at, updated_at) VALUES (?, ?, 'verified', 'verified', ?, 'new', ?, ?, ?) RETURNING id`, [reporterId, u.id, text, route, now, now]);
    await db.run('INSERT INTO report_events (report_id, actor_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?)', [row.id, reporterId, 'created', null, now]);
    await audit({ actor: reporterId, event: 'verify.complaint', target: u.id, meta: { kind, route } });
    const to = (await db.all(route === 'owner' ? `SELECT id FROM users WHERE role = 'owner'` : `SELECT id FROM users WHERE role IN ('owner', 'administrator')`)).map((x) => x.id);
    hub.emit(to, { t: 'admin_report' });
    return { ok: true, id: Number(row.id) };
  }
  return { settings, setSetting, kindOf, canGrant, grant, revoke, assertTouchable, routeFor, routeFilter, canSeeRoute, apply, requests, decide, removeOwn, list, mine, complain };
}
