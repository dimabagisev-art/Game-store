import { Router } from 'express';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { hashToken, newToken, requireAdmin } from '../auth.js';
import { deleteAccount } from '../accounts.js';
import { getSettings, setSetting, SETTING_DEFAULTS } from '../settings.js';
import { parsePaging } from '../util.js';

const num = (x) => Number(x?.n ?? 0);

/**
 * Админ-панель. Администратор управляет аккаунтами, жалобами и настройками,
 * но НЕ может читать переписку: на сервере есть только шифртекст, а ключи — на устройствах пользователей.
 */
export function adminRoutes(ctx) {
  const { db, cfg, hub, audit, sessions } = ctx;
  const r = Router();
  r.use(requireAdmin);
  const baseUrl = (req) => cfg.siteUrl || `${req.protocol}://${req.get('host')}`;

  r.get('/stats', ah(async (req, res) => {
    const day = new Date(Date.now() - 24 * 3600_000).toISOString();
    const [users, active, pending, suspended, convs, groups, msgs, msgs24, reports, files, sess] = await Promise.all([
      db.get(`SELECT COUNT(*) AS n FROM users WHERE status != 'deleted'`),
      db.get(`SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND last_seen_at > ?`, [day]),
      db.get(`SELECT COUNT(*) AS n FROM users WHERE status = 'pending'`),
      db.get(`SELECT COUNT(*) AS n FROM users WHERE status = 'suspended'`),
      db.get(`SELECT COUNT(*) AS n FROM conversations`),
      db.get(`SELECT COUNT(*) AS n FROM conversations WHERE kind = 'group'`),
      db.get(`SELECT COUNT(*) AS n FROM messages WHERE kind = 'm'`),
      db.get(`SELECT COUNT(*) AS n FROM messages WHERE kind = 'm' AND created_at > ?`, [day]),
      db.get(`SELECT COUNT(*) AS n FROM reports WHERE status = 'open'`),
      db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS s FROM blobs`),
      db.get(`SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?`, [nowIso()]),
    ]);
    res.json({
      users: num(users), activeLast24h: num(active), pending: num(pending), suspended: num(suspended),
      conversations: num(convs), groups: num(groups), messages: num(msgs), messagesLast24h: num(msgs24),
      openReports: num(reports), files: num(files), fileBytes: Number(files.s), sessions: num(sess),
      online: hub.byUser.size,
      mailEnabled: cfg.mailEnabled,
      // Метаданные, доступные серверу, — для прозрачности в панели
      note: 'Содержимое сообщений, файлов и звонков зашифровано на устройствах — администратор его не видит.',
    });
  }));

  r.get('/users', ah(async (req, res) => {
    const { page, limit } = parsePaging(req.query, { defLimit: 25, maxLimit: 100 });
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 60) : '';
    const where = [`u.status != 'deleted'`];
    const params = [];
    if (q) {
      where.push(`(u.username_lc LIKE ? OR LOWER(u.display_name) LIKE ? OR LOWER(COALESCE(u.email, '')) LIKE ?)`);
      const like = `%${q.replace(/[%_\\]/g, '')}%`;
      params.push(like, like, like);
    }
    if (['active', 'pending', 'suspended'].includes(req.query.status)) { where.push('u.status = ?'); params.push(req.query.status); }
    const total = num(await db.get(`SELECT COUNT(*) AS n FROM users u WHERE ${where.join(' AND ')}`, params));
    const rows = await db.all(
      `SELECT u.id, u.username, u.display_name, u.email, u.role, u.status, u.email_verified_at, u.created_at, u.last_seen_at
         FROM users u WHERE ${where.join(' AND ')} ORDER BY u.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    res.json({
      items: rows.map((u) => ({
        id: u.id, username: u.username, displayName: u.display_name, email: u.email, role: u.role, status: u.status,
        emailVerified: !!u.email_verified_at, createdAt: u.created_at, lastSeenAt: u.last_seen_at, online: hub.isOnline(u.id),
      })),
      total, page, limit,
    });
  }));

  async function loadTarget(req) {
    const id = parseInt(req.params.id, 10);
    const u = Number.isInteger(id) ? await db.get(`SELECT id, role, status, email, username FROM users WHERE id = ? AND status != 'deleted'`, [id]) : null;
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    return u;
  }
  const lastAdminGuard = async (u) => {
    if (u.role === 'admin' && u.status === 'active') {
      const n = num(await db.get(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'`));
      if (n <= 1) throw new HttpError(400, 'Нельзя лишить прав или заблокировать единственного администратора.');
    }
  };

  r.post('/users/:id/status', ah(async (req, res) => {
    const u = await loadTarget(req);
    const status = v.oneOf(req.body?.status, 'Статус', ['active', 'suspended'], { field: 'status' });
    if (u.id === req.user.id && status !== 'active') throw bad('Нельзя заблокировать самого себя.');
    if (status === 'suspended') await lastAdminGuard(u);
    await db.run('UPDATE users SET status = ? WHERE id = ?', [status, u.id]);
    if (status === 'suspended') {
      await db.run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
      hub.disconnectUser(u.id);
    }
    await audit({ actor: req.user.id, event: status === 'suspended' ? 'admin_suspend' : 'admin_unsuspend', target: u.id, ip: req.ip });
    res.json({ ok: true });
  }));

  r.post('/users/:id/role', ah(async (req, res) => {
    const u = await loadTarget(req);
    const role = v.oneOf(req.body?.role, 'Роль', ['user', 'admin'], { field: 'role' });
    if (role === 'user') await lastAdminGuard(u);
    await db.run('UPDATE users SET role = ? WHERE id = ?', [role, u.id]);
    await audit({ actor: req.user.id, event: 'admin_role', target: u.id, ip: req.ip, meta: { role } });
    res.json({ ok: true });
  }));

  r.post('/users/:id/logout-all', ah(async (req, res) => {
    const u = await loadTarget(req);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
    hub.disconnectUser(u.id);
    await audit({ actor: req.user.id, event: 'admin_logout_all', target: u.id, ip: req.ip });
    res.json({ ok: true });
  }));

  /** Ссылка сброса пароля — для случая, когда почта не настроена. Показывается один раз. */
  r.post('/users/:id/reset-link', ah(async (req, res) => {
    const u = await loadTarget(req);
    const token = newToken();
    await db.run(`DELETE FROM email_tokens WHERE user_id = ? AND kind = 'reset'`, [u.id]);
    await db.run('INSERT INTO email_tokens (user_id, kind, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)', [
      u.id, 'reset', hashToken(token), new Date(Date.now() + 3600_000).toISOString(), nowIso(),
    ]);
    await audit({ actor: req.user.id, event: 'admin_reset_link', target: u.id, ip: req.ip });
    res.json({ link: `${baseUrl(req)}/reset-password?token=${token}`, expiresInMinutes: 60 });
  }));

  r.delete('/users/:id', ah(async (req, res) => {
    const u = await loadTarget(req);
    if (u.id === req.user.id) throw bad('Свой аккаунт удаляйте в настройках.');
    await lastAdminGuard(u);
    hub.disconnectUser(u.id);
    const affected = await deleteAccount(db, u.id);
    hub.emit(affected, { t: 'refresh' });
    await audit({ actor: req.user.id, event: 'admin_delete_user', target: u.id, ip: req.ip });
    res.json({ ok: true });
  }));

  // ---------- Жалобы ----------
  r.get('/reports', ah(async (req, res) => {
    const status = ['open', 'resolved', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
    const rows = await db.all(
      `SELECT p.*, a.username AS reporter_name, b.username AS reported_name
         FROM reports p LEFT JOIN users a ON a.id = p.reporter_id LEFT JOIN users b ON b.id = p.reported_id
        WHERE p.status = ? ORDER BY p.created_at DESC LIMIT 200`,
      [status]
    );
    res.json({
      items: rows.map((p) => ({
        id: p.id, reporterId: p.reporter_id, reporter: p.reporter_name, reportedId: p.reported_id, reported: p.reported_name,
        conversationId: p.conversation_id, reason: p.reason, details: p.details, excerpt: p.excerpt, excerptUnverified: !!p.excerpt,
        status: p.status, note: p.resolution_note, createdAt: p.created_at, resolvedAt: p.resolved_at,
      })),
    });
  }));

  r.post('/reports/:id', ah(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const status = v.oneOf(req.body?.status, 'Статус', ['resolved', 'dismissed'], { field: 'status' });
    const note = v.text(req.body?.note ?? '', 'Заметка', { max: 500, required: false, field: 'note' });
    const { changes } = await db.run(
      `UPDATE reports SET status = ?, resolution_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'open'`,
      [status, note || null, req.user.id, nowIso(), Number.isInteger(id) ? id : 0]
    );
    if (!changes) throw new HttpError(404, 'Жалоба не найдена или уже закрыта.');
    await audit({ actor: req.user.id, event: 'report_' + status, target: id, ip: req.ip });
    res.json({ ok: true });
  }));

  // ---------- Журнал и настройки ----------
  r.get('/audit', ah(async (req, res) => {
    const rows = await db.all('SELECT id, created_at, actor_id, event, target, ip, meta FROM audit_log ORDER BY id DESC LIMIT 200');
    res.json({ items: rows.map((x) => ({ id: x.id, at: x.created_at, actor: x.actor_id, event: x.event, target: x.target, ip: x.ip, meta: x.meta })) });
  }));

  r.get('/settings', ah(async (req, res) => res.json({ settings: await getSettings(db) })));

  r.put('/settings', ah(async (req, res) => {
    const b = req.body || {};
    for (const key of Object.keys(b)) {
      if (!(key in SETTING_DEFAULTS)) throw bad('Неизвестная настройка: ' + String(key).slice(0, 40));
    }
    if (b.registration_enabled !== undefined) await setSetting(db, 'registration_enabled', b.registration_enabled && b.registration_enabled !== '0' ? '1' : '0');
    if (b.announcement !== undefined) await setSetting(db, 'announcement', v.text(b.announcement, 'Объявление', { max: 300, required: false, field: 'announcement' }));
    await audit({ actor: req.user.id, event: 'admin_settings', ip: req.ip, meta: { keys: Object.keys(b) } });
    hub.emit([...hub.byUser.keys()], { t: 'refresh' });
    res.json({ settings: await getSettings(db) });
  }));

  return r;
}
