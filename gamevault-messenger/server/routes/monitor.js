import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError, ah, bad, nowIso } from '../util.js';
import { requireAuth } from '../auth.js';
import { isStaff } from '../rbac.js';
import { LEVELS } from '../eventlog.js';

const num = (x) => Number(x?.n ?? 0);

/**
 * Повторное подтверждение личности для критических операций (роли, права, экспорт журнала, удаление аккаунта).
 * Пароль приходит в теле запроса, сравнивается с хешем и нигде не сохраняется и не логируется. Неудачная попытка фиксируется.
 * В тестовом/служебном режиме отключается только настройкой cfg.adminReauth = false.
 */
export function makeReauth({ db, cfg, audit, events }) {
  const attempts = new Map(); // userId -> [timestamps]
  return async function reauth(req, what) {
    if (cfg.adminReauth === false) return;
    const now = Date.now();
    const list = (attempts.get(req.user.id) || []).filter((t) => now - t < 15 * 60_000);
    if (list.length >= 5) throw new HttpError(429, 'Слишком много неверных паролей. Подождите 15 минут.', 'reauth');
    const pw = req.body?.password ?? req.body?.reauthPassword;
    const row = await db.get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    const ok = typeof pw === 'string' && pw.length > 0 && row?.password_hash && (await bcrypt.compare(pw, row.password_hash));
    if (!ok) {
      list.push(now); attempts.set(req.user.id, list);
      await audit({ actor: req.user.id, event: 'admin_reauth_failed', target: what, ip: req.ip });
      throw new HttpError(403, 'Для этой операции нужно повторно ввести ваш пароль.', 'reauth');
    }
    attempts.delete(req.user.id);
  };
}

const csvCell = (v) => {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // защита от формул в Excel
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * ADMIN PANEL 2.0: панель, журнал событий, мониторинг звонков и системы, оповещения.
 * Каждый маршрут проверяет право на сервере. Содержимого переписки и звонков здесь нет и быть не может.
 */
export function monitorRoutes(ctx) {
  const { db, cfg, hub, audit, rbac, events, monitor, calls } = ctx;
  const r = Router();
  r.use(requireAuth);
  r.use((req, res, next) => (isStaff(req.user.role) ? next() : next(new HttpError(403, 'Недостаточно прав.'))));
  const need = rbac.require;
  const reauth = makeReauth({ db, cfg, audit, events });
  ctx.reauth = reauth;

  // Ограничение частоты запросов к панели: не более 120 в минуту на сотрудника (тяжёлые запросы защищены и индексами)
  const hits = new Map();
  r.use(['/dashboard', '/events', '/system', '/calls', '/alerts'], (req, res, next) => {
    const now = Date.now();
    const l = (hits.get(req.user.id) || []).filter((t) => now - t < 60_000);
    if (l.length >= 120) return next(new HttpError(429, 'Слишком много запросов к панели. Подождите минуту.'));
    l.push(now); hits.set(req.user.id, l);
    if (hits.size > 2000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 60_000) hits.delete(k);
    next();
  });

  const accessLog = (req, what, extra = '') => events.fromReq(req, { type: 'logs_access', adminId: req.user.id, summary: `${what}${extra ? ` ${extra}` : ''}` });

  // ---------- Главная панель ----------
  r.get('/dashboard', need('stats.view'), ah(async (req, res) => {
    const day = new Date(Date.now() - 24 * 3600_000).toISOString();
    const week = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
    const canMon = await rbac.can(req.user.role, 'monitor.view');
    const canLogs = await rbac.can(req.user.role, 'logs.view');
    const q = (sql, p = []) => db.get(sql, p).then(num);
    const [users, active, reg24, reg7, sessions, callsTotal, calls24, errors24] = await Promise.all([
      q(`SELECT COUNT(*) AS n FROM users WHERE status != 'deleted'`),
      q(`SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND last_seen_at > ?`, [day]),
      q(`SELECT COUNT(*) AS n FROM users WHERE created_at > ?`, [day]),
      q(`SELECT COUNT(*) AS n FROM users WHERE created_at > ?`, [week]),
      q(`SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?`, [nowIso()]),
      q(`SELECT COUNT(*) AS n FROM call_history`),
      q(`SELECT COUNT(*) AS n FROM call_history WHERE started_at > ?`, [day]),
      canLogs ? events.count({ minLevel: 'error', from: day }) : Promise.resolve(null),
    ]);
    const out = {
      users, activeUsers24h: active, registrations24h: reg24, registrations7d: reg7, sessions,
      onlineNow: hub.byUser.size, calls: { total: callsTotal, last24h: calls24, live: calls.liveStats() }, errors24h: errors24,
      alerts: await monitor.openCount(),
    };
    if (canMon) {
      const s = await monitor.system();
      out.health = { server: s.server.ok, database: s.database.ok, databaseKind: s.database.kind, databasePingMs: s.database.pingMs, websocket: s.websocket.connections, uptimeSec: s.server.uptimeSec };
    }
    if (canLogs) {
      const sec = await db.all(
        `SELECT id, created_at, type, level, result, code, summary FROM event_log
          WHERE (type IN ('unauthorized', 'ws_unauthorized', 'audit:login_failed', 'audit:login_blocked_ban', 'audit:login_2fa_failed', 'alert_raised') OR type LIKE 'audit:sanction%' OR type LIKE 'audit:admin_%' OR level IN ('error', 'critical'))
          ORDER BY id DESC LIMIT 10`
      );
      out.security = sec.map((x) => ({ id: x.id, at: x.created_at, type: x.type, level: x.level, result: x.result, code: x.code, summary: x.summary }));
    }
    res.json(out);
  }));

  // ---------- Журнал событий ----------
  const filtersOf = async (req, src) => {
    const f = {};
    const s = (k) => (typeof src[k] === 'string' ? src[k].trim() : '');
    if (s('q')) f.q = s('q').slice(0, 60);
    if (/^[a-z_:0-9*]{2,48}$/i.test(s('type'))) f.type = s('type');
    if (LEVELS.includes(s('level'))) f.level = s('level');
    if (LEVELS.includes(s('minLevel'))) f.minLevel = s('minLevel');
    if (['ok', 'fail', 'denied', 'error'].includes(s('result'))) f.result = s('result');
    if (/^\d{1,10}$/.test(s('user'))) f.userId = Number(s('user'));
    if (s('from') && !Number.isNaN(Date.parse(s('from')))) f.from = new Date(s('from')).toISOString();
    if (s('to') && !Number.isNaN(Date.parse(s('to')))) f.to = new Date(s('to')).toISOString();
    if (s('ip')) {
      if (!(await rbac.can(req.user.role, 'users.view_private'))) throw new HttpError(403, 'Поиск по IP-адресу недоступен для вашей роли.');
      if (!/^[0-9a-fA-F:.]{3,45}$/.test(s('ip'))) throw bad('Некорректный IP-адрес.', 'ip');
      f.ip = s('ip');
    }
    return f;
  };

  r.get('/events', need('logs.view'), ah(async (req, res) => {
    const f = await filtersOf(req, req.query);
    if (/^\d{1,12}$/.test(String(req.query.before ?? ''))) f.before = Number(req.query.before);
    const withIp = await rbac.can(req.user.role, 'users.view_private');
    accessLog(req, 'просмотр журнала событий', Object.keys(f).filter((k) => k !== 'before').join(','));
    res.json({ ...(await events.query(f, { limit: req.query.limit, withIp })), canSeeIp: withIp, size: await events.size() });
  }));

  r.get('/events/types', need('logs.view'), ah(async (req, res) => res.json({ types: await events.types(), levels: LEVELS })));

  r.get('/events/verify', need('logs.view'), ah(async (req, res) => {
    await audit.flush?.();
    accessLog(req, 'проверка целостности журналов');
    res.json({ events: await events.verify(), audit: await audit.verify() });
  }));

  r.get('/events/:id', need('logs.view'), ah(async (req, res) => {
    const withIp = await rbac.can(req.user.role, 'users.view_private');
    const e = await events.one(String(req.params.id).slice(0, 64), { withIp });
    if (!e) throw new HttpError(404, 'Событие не найдено.');
    accessLog(req, 'просмотр события', `#${e.id}`);
    res.json({ event: e });
  }));

  /** Экспорт для уполномоченных администраторов: повторный ввод пароля, не более 5000 записей, факт экспорта пишется в журнал действий. */
  r.post('/events/export', need('logs.export'), ah(async (req, res) => {
    await reauth(req, 'logs_export');
    const f = await filtersOf(req, req.body?.filters || {});
    const format = req.body?.format === 'csv' ? 'csv' : 'json';
    const withIp = await rbac.can(req.user.role, 'users.view_private');
    const { items } = await events.query(f, { limit: 500, withIp });
    let all = items;
    let next = items.length === 500 ? items[items.length - 1].id : null;
    while (next && all.length < 5000) {
      const more = await events.query({ ...f, before: next }, { limit: 500, withIp });
      all = all.concat(more.items);
      next = more.next;
    }
    await audit({ actor: req.user.id, event: 'logs_export', ip: req.ip, meta: { format, records: all.length, filters: Object.keys(f) } });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.setHeader('Content-Disposition', `attachment; filename="gamevault-events-${stamp}.${format}"`);
    if (format === 'json') {
      res.type('application/json').send(JSON.stringify({ exportedAt: nowIso(), exportedBy: req.user.id, count: all.length, truncated: !!next, events: all }, null, 2));
    } else {
      const cols = ['id', 'eventId', 'at', 'type', 'level', 'result', 'code', 'userId', 'adminId', ...(withIp ? ['ip'] : []), 'device', 'refId', 'summary'];
      res.type('text/csv; charset=utf-8').send('\ufeff' + [cols.join(','), ...all.map((e) => cols.map((c) => csvCell(e[c])).join(','))].join('\r\n'));
    }
  }));

  // История административно значимых действий над пользователем (журнал аудита; переписки здесь нет)
  r.get('/users/:id/activity', need('users.view'), ah(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw new HttpError(404, 'Пользователь не найден.');
    const withIp = await rbac.can(req.user.role, 'users.view_private');
    const admin = await db.all(
      `SELECT id, created_at, actor_id, event, reason FROM audit_log WHERE target = ? AND (event LIKE 'sanction%' OR event LIKE 'admin%' OR event LIKE 'role%' OR event LIKE 'verify%' OR event LIKE 'economy%' OR event LIKE 'gift%') ORDER BY id DESC LIMIT 50`,
      [String(id)]
    );
    const recent = await events.query({ userId: id }, { limit: 30, withIp });
    accessLog(req, 'просмотр активности пользователя', `#${id}`);
    res.json({ admin: admin.map((a) => ({ id: a.id, at: a.created_at, by: a.actor_id, event: a.event, reason: a.reason })), events: recent.items });
  }));

  // ---------- Мониторинг ----------
  r.get('/system', need('monitor.view'), ah(async (req, res) => res.json(await monitor.system())));
  r.get('/calls/stats', need('monitor.view'), ah(async (req, res) => res.json(await monitor.callStats(Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 90)))));

  // ---------- Оповещения ----------
  r.get('/alerts', need('alerts.view'), ah(async (req, res) => {
    res.json({ items: await monitor.list({ open: req.query.all !== '1' }), counts: await monitor.openCount() });
  }));
  r.post('/alerts/check', need('alerts.manage'), ah(async (req, res) => {
    await monitor.pingDb();
    res.json({ raised: await monitor.evaluate(), counts: await monitor.openCount() });
  }));
  r.post('/alerts/:id/ack', need('alerts.manage'), ah(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw new HttpError(404, 'Оповещение не найдено.');
    const ok = await monitor.ack(id, req.user.id);
    if (!ok) throw new HttpError(404, 'Оповещение не найдено или уже обработано.');
    await audit({ actor: req.user.id, event: 'alert_ack', target: id, ip: req.ip });
    res.json({ ok: true });
  }));

  return r;
}
