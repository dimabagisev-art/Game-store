import { availableKeys,rulesFor } from '../access.js';
import { Router } from 'express';
import { HttpError, ah, bad, nowIso, parsePaging } from '../util.js';
import * as v from '../validators.js';
import { hashToken, newToken, requireAuth } from '../auth.js';
import { deleteAccount } from '../accounts.js';
import { getSettings, setSetting, SETTING_DEFAULTS } from '../settings.js';
import { PERMS, ROLES, EDITABLE_ROLES, DEFAULT_PERMS, OBSERVER_ALLOWED, isStaff, rankOf } from '../rbac.js';
import { DURATIONS } from '../sanctions.js';
import { newsAdminRoutes } from './news.js';
import { economyAdminRoutes } from './economy.js';

const num = (x) => Number(x?.n ?? 0);
export const REPORT_STATUSES = ['new', 'reviewing', 'resolved', 'dismissed'];

/**
 * Админ-панель. Каждый маршрут проверяет право (rbac.require) на сервере; скрытие кнопок в интерфейсе — только удобство.
 * Администрация НЕ может читать переписку: на сервере только шифртекст, ключи — на устройствах пользователей.
 * Чувствительные данные (email, IP) отдаются только при праве users.view_private (у модератора и поддержки его нет).
 * В журнале нет маршрутов изменения или удаления записей.
 */
export function adminRoutes(ctx) {
  const { db, cfg, hub, audit, rbac, sanctions, verify } = ctx;
  const touch = async (actor, u) => { rbac.assertCanActOn(actor, u); await verify.assertTouchable(actor, u.id); };
  const r = Router();
  r.use(requireAuth);
  // Любой маршрут панели доступен только сотрудникам; остальное — по конкретным правам.
  r.use((req, res, next) => (isStaff(req.user.role) ? next() : next(new HttpError(403, 'Недостаточно прав.'))));
  const need = rbac.require;
  const baseUrl = (req) => cfg.siteUrl || `${req.protocol}://${req.get('host')}`;

  const reasonOf = (b, { required = true } = {}) =>
    v.text(b?.reason ?? '', 'Причина', { min: required ? 3 : 0, max: 300, required, field: 'reason' });

  /** Права текущего сотрудника — для построения интерфейса. */
  r.get('/me', ah(async (req, res) => {
    res.json({ role: req.user.role, perms: await rbac.permsOf(req.user.role), allPerms: PERMS, roles: ROLES });
  }));

  r.get('/stats', need('stats.view'), ah(async (req, res) => {
    const day = new Date(Date.now() - 24 * 3600_000).toISOString();
    const q = (sql, p = []) => db.get(sql, p);
    const [users, active, pending, banned, convs, groups, msgs, msgs24, reports, files, sess] = await Promise.all([
      q(`SELECT COUNT(*) AS n FROM users WHERE status != 'deleted'`),
      q(`SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND last_seen_at > ?`, [day]),
      q(`SELECT COUNT(*) AS n FROM users WHERE status = 'pending'`),
      q(`SELECT COUNT(DISTINCT user_id) AS n FROM sanctions WHERE kind = 'ban' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`, [nowIso()]),
      q(`SELECT COUNT(*) AS n FROM conversations`),
      q(`SELECT COUNT(*) AS n FROM conversations WHERE kind = 'group'`),
      q(`SELECT COUNT(*) AS n FROM messages WHERE kind = 'm'`),
      q(`SELECT COUNT(*) AS n FROM messages WHERE kind = 'm' AND created_at > ?`, [day]),
      q(`SELECT COUNT(*) AS n FROM reports WHERE status IN ('new', 'reviewing')`),
      q(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS s FROM blobs`),
      q(`SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?`, [nowIso()]),
    ]);
    res.json({
      users: num(users), activeLast24h: num(active), pending: num(pending), banned: num(banned),
      conversations: num(convs), groups: num(groups), messages: num(msgs), messagesLast24h: num(msgs24),
      openReports: num(reports), files: num(files), fileBytes: Number(files.s), sessions: num(sess),
      online: hub.byUser.size, mailEnabled: cfg.mailEnabled,
      note: 'Содержимое сообщений, файлов и звонков зашифровано на устройствах — администрация его не видит.',
    });
  }));

  // ---------- Пользователи ----------
  r.get('/users', need('users.view'), ah(async (req, res) => {
    const priv = await rbac.can(req.user.role, 'users.view_private');
    const { page, limit } = parsePaging(req.query, { defLimit: 25, maxLimit: 100 });
    const raw = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 60) : '';
    const where = [`u.status != 'deleted'`];
    const params = [];
    if (raw) {
      const like = `%${raw.replace(/^@/, '').replace(/[%_\\]/g, '')}%`;
      const parts = [`u.username_lc LIKE ?`, `LOWER(u.display_name) LIKE ?`];
      params.push(like, like);
      if (/^#?\d{1,10}$/.test(raw)) { parts.push('u.id = ?'); params.push(Number(raw.replace('#', ''))); }
      if (priv) { parts.push(`LOWER(COALESCE(u.email, '')) LIKE ?`); params.push(like); }
      where.push(`(${parts.join(' OR ')})`);
    }
    if (['active', 'pending', 'suspended'].includes(req.query.status)) { where.push('u.status = ?'); params.push(req.query.status); }
    if (ROLES.includes(req.query.role)) { where.push('u.role = ?'); params.push(req.query.role); }
    const total = num(await db.get(`SELECT COUNT(*) AS n FROM users u WHERE ${where.join(' AND ')}`, params));
    const rows = await db.all(
      `SELECT u.id, u.username, u.display_name, u.email, u.role, u.status, u.email_verified_at, u.created_at, u.last_seen_at
         FROM users u WHERE ${where.join(' AND ')} ORDER BY u.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    const ids = rows.map((x) => x.id);
    const banned = new Set();
    if (ids.length) {
      const ph = ids.map(() => '?').join(',');
      const b = await db.all(
        `SELECT DISTINCT user_id FROM sanctions WHERE kind = 'ban' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND user_id IN (${ph})`,
        [nowIso(), ...ids]
      );
      for (const x of b) banned.add(x.user_id);
    }
    res.json({
      items: rows.map((u) => ({
        id: u.id, username: u.username, displayName: u.display_name, role: u.role, status: u.status, banned: banned.has(u.id),
        ...(priv ? { email: u.email } : {}),
        emailVerified: !!u.email_verified_at, createdAt: u.created_at, lastSeenAt: u.last_seen_at, online: hub.isOnline(u.id),
      })),
      total, page, limit,
    });
  }));

  async function loadTarget(req) {
    const id = parseInt(req.params.id, 10);
    const u = Number.isInteger(id)
      ? await db.get(`SELECT id, role, status, email, username, display_name, created_at, last_seen_at, email_verified_at, lang, totp_enabled FROM users WHERE id = ? AND status != 'deleted'`, [id])
      : null;
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    return u;
  }

  r.get('/users/:id', need('users.view'), ah(async (req, res) => {
    const u = await loadTarget(req);
    const priv = await rbac.can(req.user.role, 'users.view_private');
    const [active, history, reports, sess, devs] = await Promise.all([
      sanctions.active(u.id),
      sanctions.history(u.id),
      db.all(`SELECT id, category, status, created_at FROM reports WHERE reported_id = ? ORDER BY id DESC LIMIT 20`, [u.id]),
      db.all('SELECT id, created_at, last_used_at, user_agent, ip FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_used_at DESC', [u.id, nowIso()]),
      db.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?', [u.id, nowIso()]),
    ]);
    const keys=req.user.role==='owner' && u.role==='user'?await availableKeys(db,cfg,u.id):null;
    const rules=keys?await db.all(`SELECT r.kind,MAX(r.until_at) AS until_at FROM access_rules r JOIN sanctions s ON s.id=r.sanction_id
      WHERE s.user_id=? AND s.revoked_at IS NULL AND r.until_at>? GROUP BY r.kind`,[u.id,nowIso()]):[];
    res.json({
      ...(keys?{access:{ip:!!keys.ip.length,device:keys.device.length,phone:!!keys.phone.length,rules}}:{}),
      user: {
        id: u.id, username: u.username, displayName: u.display_name, role: u.role, status: u.status, createdAt: u.created_at,
        lastSeenAt: u.last_seen_at, online: hub.isOnline(u.id), emailVerified: !!u.email_verified_at, lang: u.lang,
        twoFactor: !!u.totp_enabled,
        ...(priv ? { email: u.email } : {}),
      },
      active: { ban: sanctions.shape(active.ban), mute: sanctions.shape(active.mute), spam: sanctions.shape(active.spam) },
      history: history.map((s) => ({
        id: s.id, kind: s.kind, reason: s.reason, source: s.source, by: s.by_username || (s.source === 'auto' ? 'auto' : null),
        createdAt: s.created_at, expiresAt: s.expires_at, revokedAt: s.revoked_at, revokeReason: s.revoke_reason,
      })),
      reports: reports.map((x) => ({ id: x.id, category: x.category, status: x.status, createdAt: x.created_at })),
      sessionCount: num(devs),
      // IP и устройства — только при праве на чувствительные данные
      sessions: priv ? sess.map((s) => ({ id: s.id, createdAt: s.created_at, lastUsedAt: s.last_used_at, userAgent: s.user_agent, ip: s.ip })) : undefined,
    });
  }));

  // ---------- Наказания ----------
  const KIND_PERM = { ban: 'users.block', mute: 'users.mute', spam: 'users.spamblock', warn: 'users.warn' };

  r.post('/users/:id/sanction', ah(async (req, res) => {
    const b = req.body || {};
    const kind = v.oneOf(b.kind, 'Тип', Object.keys(KIND_PERM), { field: 'kind' });
    if (!(await rbac.can(req.user.role, KIND_PERM[kind]))) throw new HttpError(403, 'Недостаточно прав.');
    const u = await loadTarget(req);
    await touch(req.user, u);
    const reason = reasonOf(b);
    let duration = 'permanent';
    if (kind !== 'warn') {
      duration = v.oneOf(b.duration, 'Срок', Object.keys(DURATIONS), { field: 'duration' });
      if (duration === 'permanent' && !(await rbac.can(req.user.role, 'sanctions.permanent'))) {
        throw new HttpError(403, 'Бессрочные наказания вам недоступны.');
      }
    }
    const scope=b.scope??'account';
    let rules=[];
    if(scope!=='account'){
      if(kind!=='ban' || req.user.role!=='owner' || u.role!=='user') throw new HttpError(403,'Недостаточно прав.');
      await ctx.reauth(req,'linked_ban');
      rules=await rulesFor(db,cfg,u.id,scope);
    }
    const out = await sanctions.issue({ userId: u.id, kind, reason, duration, by: req.user.id,rules,ownerOnly:scope!=='account' });
    await audit({ actor: req.user.id, event: 'sanction_' + kind, target: u.id, ip: req.ip, reason, next: { id: out.id, duration, scope, deviceCount:out.deviceCount, expiresAt: out.expiresAt } });
    res.status(201).json({ ok: true, id: out.id, deviceCount:out.deviceCount, expiresAt: out.expiresAt });
  }));

  async function checkLinkedRevoke(req,id){
    if(req.user.role!=='owner' && await db.get('SELECT 1 AS n FROM access_rules WHERE sanction_id=? AND owner_only=1 AND until_at>?',[id,nowIso()]))
      throw new HttpError(403,'Только для владельца.');
  }

  r.post('/sanctions/:id/revoke', need('users.sanction_revoke'), ah(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const s = Number.isInteger(id) ? await db.get('SELECT id, user_id, kind, expires_at FROM sanctions WHERE id = ?', [id]) : null;
    if (!s) throw new HttpError(404, 'Наказание не найдено.');
    const u = await db.get('SELECT id, role, status FROM users WHERE id = ?', [s.user_id]);
    if(u?.status==='deleted' && s.kind==='ban'){
      if(req.user.role!=='owner') throw new HttpError(403,'Только для владельца.');
      await ctx.reauth(req,'deleted_ban_revoke');
    }
    if (u && u.id !== req.user.id) await touch(req.user, u);
    else if (u) throw new HttpError(403, 'Нельзя снять наказание с самого себя.');
    const reason = reasonOf(req.body);
    await checkLinkedRevoke(req,id);
    await sanctions.revoke(id, req.user.id, reason);
    await audit({ actor: req.user.id, event: 'sanction_revoked', target: s.user_id, ip: req.ip, reason, old: { id, kind: s.kind, expiresAt: s.expires_at }, next: 'revoked' });
    res.json({ ok: true });
  }));

  r.post('/users/:id/logout-all', need('users.sessions_kill'), ah(async (req, res) => {
    const u = await loadTarget(req);
    await touch(req.user, u);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
    hub.disconnectUser(u.id);
    await audit({ actor: req.user.id, event: 'admin_logout_all', target: u.id, ip: req.ip });
    res.json({ ok: true });
  }));

  /** Ссылка сброса пароля (почта может быть не настроена). Даёт вход в аккаунт — поэтому только право settings.manage. */
  r.post('/users/:id/reset-link', need('settings.manage'), ah(async (req, res) => {
    const u = await loadTarget(req);
    await touch(req.user, u);
    const token = newToken();
    await db.run(`DELETE FROM email_tokens WHERE user_id = ? AND kind = 'reset'`, [u.id]);
    await db.run('INSERT INTO email_tokens (user_id, kind, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)', [
      u.id, 'reset', hashToken(token), new Date(Date.now() + 3600_000).toISOString(), nowIso(),
    ]);
    await audit({ actor: req.user.id, event: 'admin_reset_link', target: u.id, ip: req.ip });
    res.json({ link: `${baseUrl(req)}/reset-password?token=${token}`, expiresInMinutes: 60 });
  }));

  r.delete('/users/:id', need('users.block'), ah(async (req, res) => {
    if (!(await rbac.can(req.user.role, 'sanctions.permanent'))) throw new HttpError(403, 'Недостаточно прав.');
    const u = await loadTarget(req);
    await touch(req.user, u);
    const reason = reasonOf(req.body);
    await ctx.reauth(req, 'admin_delete_user');
    hub.disconnectUser(u.id);
    const affected = await deleteAccount(db, u.id);
    hub.emit(affected, { t: 'refresh' });
    await audit({ actor: req.user.id, event: 'admin_delete_user', target: u.id, ip: req.ip, reason });
    res.json({ ok: true });
  }));

  // ---------- Роли и права (только владелец, по умолчанию) ----------
  r.post('/users/:id/role', need('roles.assign'), ah(async (req, res) => {
    const u = await loadTarget(req);
    const role = v.oneOf(req.body?.role, 'Роль', ['administrator', 'moderator', 'support', 'observer', 'user'], { field: 'role' });
    await ctx.reauth(req, 'admin_role'); // критическая операция: повторный ввод пароля
    // нельзя менять свою роль и роль владельца; нельзя назначить роль не ниже своей (кроме владельца)
    await touch(req.user, u);
    if (req.user.role !== 'owner' && rankOf(role) >= rankOf(req.user.role)) throw new HttpError(403, 'Нельзя выдать роль не ниже своей.');
    if (u.role === role) return res.json({ ok: true });
    await db.run('UPDATE users SET role = ? WHERE id = ?', [role, u.id]);
    // права могли измениться — перезапускаем realtime-сессии, чтобы клиент перечитал профиль
    hub.emit([u.id], { t: 'refresh' });
    await audit({ actor: req.user.id, event: 'admin_role', target: u.id, ip: req.ip, old: u.role, next: role, reason: reasonOf(req.body, { required: false }) || null });
    res.json({ ok: true });
  }));

  r.get('/roles', need('roles.assign'), ah(async (req, res) => {
    const out = {};
    for (const role of EDITABLE_ROLES) out[role] = await rbac.permsOf(role);
    res.json({ roles: out, perms: PERMS, observerAllowed: OBSERVER_ALLOWED, defaults: DEFAULT_PERMS });
  }));

  r.put('/roles/:role', need('roles.assign'), ah(async (req, res) => {
    const role = req.params.role;
    if (!EDITABLE_ROLES.includes(role)) throw new HttpError(400, 'Права этой роли изменять нельзя.');
    const perms = Array.isArray(req.body?.perms) ? req.body.perms : null;
    if (!perms || perms.some((p) => typeof p !== 'string')) throw bad('Некорректный список прав.');
    await ctx.reauth(req, 'role_perms');
    const old = await rbac.permsOf(role);
    const next = await rbac.setPerms(role, perms);
    await audit({ actor: req.user.id, event: 'role_perms_changed', target: role, ip: req.ip, old, next });
    res.json({ perms: next });
  }));

  r.get('/staff', need('roles.assign'), ah(async (req, res) => {
    const rows = await db.all(`SELECT id, username, display_name, role, last_seen_at FROM users WHERE role IN ('owner','administrator','moderator','support','observer') AND status != 'deleted' ORDER BY id`);
    res.json({ items: rows.map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role, lastSeenAt: u.last_seen_at })) });
  }));

  // ---------- Жалобы и обращения ----------
  const reportShape = (p, priv) => ({
    id: p.id, category: p.category, reason: p.reason, status: p.status,
    reporterId: p.reporter_id, reporter: p.reporter_name, reportedId: p.reported_id, reported: p.reported_name,
    conversationId: p.conversation_id, details: p.details,
    // Цитату пользователь приложил добровольно; сервер не может её проверить — переписка зашифрована.
    excerpt: p.excerpt, excerptUnverified: !!p.excerpt,
    assignedTo: p.assigned_to, assignee: p.assignee_name, linkedAccess:!!p.linked_access, sanctionId: p.sanction_id,
    note: p.resolution_note, createdAt: p.created_at, updatedAt: p.updated_at, resolvedAt: p.resolved_at,
  });
  const REPORT_SELECT = `SELECT p.*, a.username AS reporter_name, b.username AS reported_name, c.username AS assignee_name
    FROM reports p LEFT JOIN users a ON a.id = p.reporter_id LEFT JOIN users b ON b.id = p.reported_id LEFT JOIN users c ON c.id = p.assigned_to`;

  r.get('/reports', need('reports.view'), ah(async (req, res) => {
    const where = [];
    const params = [];
    if(req.query.status==='open') where.push("p.status IN ('new','reviewing')");
    else if (REPORT_STATUSES.includes(req.query.status)) { where.push('p.status = ?'); params.push(req.query.status); }
    if (typeof req.query.category === 'string' && /^[a-z_]{2,20}$/.test(req.query.category)) { where.push('p.category = ?'); params.push(req.query.category); }
    if (req.query.assigned === 'me') { where.push('p.assigned_to = ?'); params.push(req.user.id); }
    else if (req.query.assigned === 'none') where.push('p.assigned_to IS NULL');
    const rf = verify.routeFilter(req.user.role);
    if (rf) where.push(rf);
    const rows = await db.all(
      `${REPORT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.id DESC LIMIT 200`, params
    );
    res.json({ items: rows.map((p) => reportShape(p)) });
  }));

  r.get('/reports/:id', need('reports.view'), ah(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const p = Number.isInteger(id) ? await db.get(`${REPORT_SELECT} WHERE p.id = ?`, [id]) : null;
    if (!p || !verify.canSeeRoute(req.user.role, p.route)) throw new HttpError(404, 'Обращение не найдено.');
    const events = await db.all(
      `SELECT e.id, e.kind, e.note, e.created_at, e.actor_id, u.username, u.role FROM report_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.report_id = ? ORDER BY e.id`, [id]
    );
    let sanctionList = [];
    if (p.reported_id) sanctionList = (await sanctions.history(p.reported_id)).slice(0, 20);
    res.json({
      report: reportShape(p),
      events: events.map((e) => ({ id: e.id, kind: e.kind, note: e.note, at: e.created_at, actor: e.username, actorRole: e.role })),
      sanctions: sanctionList.map((s) => ({ id: s.id, kind: s.kind, reason: s.reason, createdAt: s.created_at, expiresAt: s.expires_at, revokedAt: s.revoked_at })),
    });
  }));

  async function loadReport(req) {
    const id = parseInt(req.params.id, 10);
    const p = Number.isInteger(id) ? await db.get('SELECT * FROM reports WHERE id = ?', [id]) : null;
    if (!p || !verify.canSeeRoute(req.user.role, p.route)) throw new HttpError(404, 'Обращение не найдено.');
    return p;
  }
  const addEvent = (reportId, actorId, kind, note) =>
    db.run('INSERT INTO report_events (report_id, actor_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?)', [reportId, actorId, kind, note || null, nowIso()]);
  const needHandle = async (req, p) => {
    const perm = p.category === 'appeal' ? 'appeals.handle' : 'reports.handle';
    if (!(await rbac.can(req.user.role, perm))) throw new HttpError(403, 'Недостаточно прав.');
  };

  r.post('/reports/:id/status', need('reports.view'), ah(async (req, res) => {
    const p = await loadReport(req);
    await needHandle(req, p);
    const status = v.oneOf(req.body?.status, 'Статус', REPORT_STATUSES, { field: 'status' });
    const note = v.text(req.body?.note ?? '', 'Заметка', { max: 500, required: false, field: 'note' });
    const closing = status === 'resolved' || status === 'dismissed';
    if(p.category==='appeal' && p.reporter_id===req.user.id) throw new HttpError(403,'Нельзя снять наказание с самого себя.');
    if(p.category==='appeal' && closing && !note) throw bad('Укажите решение для автора апелляции.');
    if(p.category==='appeal' && req.body?.revoke && status!=='resolved') throw bad('Выберите статус «Решена».');
    // Апелляцию можно удовлетворить, сняв оспариваемое наказание
    if (p.category === 'appeal' && status === 'resolved' && req.body?.revoke && p.sanction_id) {
      if (!(await rbac.can(req.user.role, 'users.sanction_revoke'))) throw new HttpError(403, 'Недостаточно прав для снятия наказания.');
      const s = await db.get('SELECT id, user_id, revoked_at FROM sanctions WHERE id = ?', [p.sanction_id]);
      if(s && !s.revoked_at && p.linked_access){
        if(!p.reporter_id||s.user_id===p.reporter_id||req.user.role!=='owner') throw new HttpError(403,'Недостаточно прав.');
        await db.run('INSERT INTO access_exceptions(sanction_id,user_id) VALUES(?,?) ON CONFLICT DO NOTHING',[s.id,p.reporter_id]);
        await audit({actor:req.user.id,event:'access_exception',target:p.reporter_id,ip:req.ip,meta:{sanction:s.id,report:p.id}});
      } else if (s && !s.revoked_at) {
        if(s.user_id!==p.reporter_id || s.user_id===req.user.id) throw new HttpError(403,'Недостаточно прав.');
        const u = await db.get('SELECT id, role, status FROM users WHERE id = ?', [s.user_id]);
        if(u?.status==='deleted') throw new HttpError(403,'Недостаточно прав.');
        if (u && u.id !== req.user.id) await touch(req.user, u);
        await checkLinkedRevoke(req,s.id);
        await sanctions.revoke(s.id, req.user.id, note || 'Апелляция удовлетворена');
        await audit({ actor: req.user.id, event: 'sanction_revoked', target: s.user_id, ip: req.ip, reason: 'appeal #' + p.id, next: 'revoked' });
      }
    }
    await db.run(
      `UPDATE reports SET status = ?, resolution_note = ?, resolved_by = ?, resolved_at = ?, updated_at = ?,
         assigned_to = COALESCE(assigned_to, ?) WHERE id = ?`,
      [status, note || null, closing ? req.user.id : null, closing ? nowIso() : null, nowIso(), req.user.id, p.id]
    );
    await addEvent(p.id, req.user.id, 'status:' + status, note);
    if (closing && p.reporter_id) await sanctions.notice(p.reporter_id, 'report_update', { id: p.id, status, category: p.category });
    await audit({ actor: req.user.id, event: 'report_' + status, target: p.id, ip: req.ip, old: p.status, next: status, reason: note || null });
    res.json({ ok: true });
  }));

  r.post('/reports/:id/assign', need('reports.assign'), ah(async (req, res) => {
    const p = await loadReport(req);
    const uid = req.body?.userId == null ? null : v.int(req.body.userId, 'Модератор', { min: 1, max: 2 ** 31 - 1, field: 'userId' });
    if (uid != null) {
      const a = await db.get(`SELECT id, role FROM users WHERE id = ? AND status = 'active'`, [uid]);
      const perm = p.category === 'appeal' ? 'appeals.handle' : 'reports.handle';
      if (!a || !(await rbac.can(a.role, perm))) throw bad('Этого сотрудника нельзя назначить ответственным.');
    }
    await db.run('UPDATE reports SET assigned_to = ?, updated_at = ? WHERE id = ?', [uid, nowIso(), p.id]);
    if (uid != null) await db.run(`UPDATE reports SET status = 'reviewing' WHERE id = ? AND status = 'new'`, [p.id]);
    await addEvent(p.id, req.user.id, 'assign', uid == null ? '—' : String(uid));
    await audit({ actor: req.user.id, event: 'report_assign', target: p.id, ip: req.ip, old: p.assigned_to, next: uid });
    res.json({ ok: true });
  }));

  /** Запрос доказательств у автора обращения. Автор может ответить и приложить материалы добровольно. */
  r.post('/reports/:id/request-evidence', need('reports.reply'), ah(async (req, res) => {
    const p = await loadReport(req);
    if (!p.reporter_id) throw bad('У обращения нет автора.');
    const note = v.text(req.body?.note, 'Что нужно уточнить', { min: 3, max: 500, field: 'note' });
    await addEvent(p.id, req.user.id, 'evidence_request', note);
    await db.run(`UPDATE reports SET updated_at = ?, status = CASE WHEN status = 'new' THEN 'reviewing' ELSE status END WHERE id = ?`, [nowIso(), p.id]);
    await sanctions.notice(p.reporter_id, 'evidence_request', { id: p.id });
    await audit({ actor: req.user.id, event: 'report_evidence_request', target: p.id, ip: req.ip });
    res.json({ ok: true });
  }));

  r.post('/reports/:id/reply', need('reports.reply'), ah(async (req, res) => {
    const p = await loadReport(req);
    const note = v.text(req.body?.note, 'Ответ', { min: 1, max: 1000, field: 'note' });
    const internal = !!req.body?.internal;
    await addEvent(p.id, req.user.id, internal ? 'internal_note' : 'reply', note);
    if (!internal && p.reporter_id) await sanctions.notice(p.reporter_id, 'report_reply', { id: p.id });
    res.json({ ok: true });
  }));

  // ---------- Журнал (только чтение; право audit.view — по умолчанию у владельца) ----------
  r.get('/audit', need('audit.view'), ah(async (req, res) => {
    const { page, limit } = parsePaging(req.query, { defLimit: 50, maxLimit: 200 });
    const where = [];
    const params = [];
    if (typeof req.query.event === 'string' && /^[a-z_:0-9]{2,40}$/.test(req.query.event)) { where.push('a.event = ?'); params.push(req.query.event); }
    if (/^\d{1,10}$/.test(String(req.query.actor ?? ''))) { where.push('a.actor_id = ?'); params.push(Number(req.query.actor)); }
    if (/^\d{1,10}$/.test(String(req.query.target ?? ''))) { where.push('a.target = ?'); params.push(String(req.query.target)); }
    const wh = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = num(await db.get(`SELECT COUNT(*) AS n FROM audit_log a ${wh}`, params));
    const rows = await db.all(
      `SELECT a.id, a.created_at, a.actor_id, u.username AS actor_name, a.event, a.target, a.ip, a.meta, a.old_value, a.new_value, a.reason
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${wh} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    res.json({
      items: rows.map((x) => ({ id: x.id, at: x.created_at, actor: x.actor_id, actorName: x.actor_name, event: x.event, target: x.target, ip: x.ip, meta: x.meta, old: x.old_value, next: x.new_value, reason: x.reason })),
      total, page, limit,
    });
  }));

  r.get('/audit/verify', need('audit.view'), ah(async (req, res) => {
    await audit.flush?.();
    res.json(await audit.verify());
  }));

  // ---------- Настройки ----------
  r.get('/settings', need('settings.manage'), ah(async (req, res) => res.json({ settings: await getSettings(db) })));

  r.put('/settings', need('settings.manage'), ah(async (req, res) => {
    const b = req.body || {};
    for (const key of Object.keys(b)) {
      if (!(key in SETTING_DEFAULTS)) throw bad('Неизвестная настройка: ' + String(key).slice(0, 40));
    }
    const before = await getSettings(db);
    const updates = {};
    if (b.registration_enabled !== undefined) updates.registration_enabled = b.registration_enabled && b.registration_enabled !== '0' ? '1' : '0';
    if (b.announcement !== undefined) updates.announcement = v.text(b.announcement, 'Объявление', { max: 300, required: false, field: 'announcement' });
    if (b.contact_email !== undefined) {
      const raw = String(b.contact_email ?? '').trim();
      updates.contact_email = raw ? v.email(raw, { field: 'contact_email' }) : '';
    }
    if (b.operator_name !== undefined) updates.operator_name = v.text(b.operator_name, 'Оператор данных', { max: 120, required: false, field: 'operator_name' });
    await db.tx(async tx => {
      for (const [key,value] of Object.entries(updates)) await setSetting(tx,key,value);
    });
    const after = await getSettings(db);
    const changed = Object.keys(b).filter((k) => before[k] !== after[k]);
    await audit({
      actor: req.user.id, event: 'admin_settings', ip: req.ip,
      old: Object.fromEntries(changed.map((k) => [k, before[k]])), next: Object.fromEntries(changed.map((k) => [k, after[k]])),
    });
    hub.emit([...hub.byUser.keys()], { t: 'refresh' });
    res.json({ settings: after });
  }));

  r.use('/news', newsAdminRoutes(ctx, { need }));
  { const { eco, gifts } = economyAdminRoutes(ctx, { need }); r.use('/economy', eco); r.use('/gifts', gifts); }

  return r;
}
