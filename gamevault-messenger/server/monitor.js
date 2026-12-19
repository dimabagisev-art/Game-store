import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { nowIso } from './util.js';

/**
 * Мониторинг и оповещения (ADMIN PANEL 2.0).
 * Показываем только то, что действительно измерили. Чего у Render/Neon не узнать из процесса — отдаём как null («Недоступно»), а не выдумываем.
 * Состояние живёт в памяти одного процесса (как и WebSocket-хаб): после перезапуска счётчики API начинаются заново, журнал и оповещения — в БД.
 */
export const ALERT_LEVELS = ['info', 'warning', 'critical'];
const rank = (l) => ALERT_LEVELS.indexOf(l);
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const MIN = 60_000;

export function createMonitor({ db, hub, calls, events, cfg = {} }) {
  const startedAt = Date.now();
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let cpuPrev = { at: Date.now(), usage: process.cpuUsage() };
  const buckets = new Map(); // minute -> { n, err5, err4, slow, ms }
  const dbSamples = []; // { at, ms, ok }
  const softLimitBytes = (cfg.storageSoftLimitMb ?? 450) * 1024 * 1024; // Neon Free: 512 МБ; предупреждаем заранее

  // ---------- метрики API ----------
  /** Express-middleware: считает запросы, ошибки и задержки (без путей и параметров — только числа). */
  function apiStats(req, res, next) {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const k = Math.floor(Date.now() / MIN);
      let b = buckets.get(k);
      if (!b) {
        b = { n: 0, err5: 0, err4: 0, slow: 0, ms: 0 };
        buckets.set(k, b);
        for (const key of buckets.keys()) if (key < k - 60) buckets.delete(key);
      }
      b.n++; b.ms += ms;
      if (res.statusCode >= 500) b.err5++;
      else if (res.statusCode === 401 || res.statusCode === 403) b.err4++;
      if (ms > 1500) b.slow++;
    });
    next();
  }
  function apiWindow(minutes) {
    const now = Math.floor(Date.now() / MIN);
    const a = { requests: 0, errors5xx: 0, denied: 0, slow: 0, avgMs: null };
    let ms = 0;
    for (const [k, b] of buckets) if (k > now - minutes) { a.requests += b.n; a.errors5xx += b.err5; a.denied += b.err4; a.slow += b.slow; ms += b.ms; }
    if (a.requests) a.avgMs = Math.round(ms / a.requests);
    return a;
  }

  // ---------- база данных ----------
  async function pingDb() {
    const t0 = process.hrtime.bigint();
    let ok = true;
    try { await db.get('SELECT 1 AS ok'); } catch { ok = false; }
    const ms = Math.round(Number(process.hrtime.bigint() - t0) / 1e6);
    dbSamples.push({ at: Date.now(), ms, ok });
    if (dbSamples.length > 120) dbSamples.shift();
    return { ok, ms };
  }
  const dbKind = () => (cfg.databaseUrl || cfg.pgliteInstance ? 'PostgreSQL' : 'SQLite');
  async function dbSize() {
    try {
      if (dbKind() === 'PostgreSQL') { const r = await db.get('SELECT pg_database_size(current_database()) AS s'); return Number(r.s); }
    } catch { /* нет права или не PostgreSQL */ }
    return null;
  }

  // ---------- снимок состояния ----------
  async function system() {
    const mem = process.memoryUsage();
    const now = Date.now();
    const cu = process.cpuUsage();
    const dt = (now - cpuPrev.at) * 1000; // мкс
    const cpuPct = dt > 0 ? Math.min(100, Math.round(((cu.user - cpuPrev.usage.user + cu.system - cpuPrev.usage.system) / dt / (os.cpus().length || 1)) * 1000) / 10) : null;
    cpuPrev = { at: now, usage: cu };
    const p = await pingDb();
    const recent = dbSamples.filter((s) => now - s.at < 10 * MIN);
    const dbAvg = recent.filter((s) => s.ok).length ? Math.round(recent.filter((s) => s.ok).reduce((a, s) => a + s.ms, 0) / recent.filter((s) => s.ok).length) : null;
    const size = await dbSize();
    return {
      server: { ok: true, uptimeSec: Math.round(process.uptime()), startedAt: new Date(startedAt).toISOString(), node: process.version, env: cfg.isProd ? 'production' : 'development' },
      memory: { rssMb: Math.round(mem.rss / 1048576), heapUsedMb: Math.round(mem.heapUsed / 1048576), heapTotalMb: Math.round(mem.heapTotal / 1048576), systemTotalMb: Math.round(os.totalmem() / 1048576), systemFreeMb: Math.round(os.freemem() / 1048576) },
      cpu: { processPercent: cpuPct, load1: Math.round(os.loadavg()[0] * 100) / 100, cores: os.cpus().length || null },
      eventLoop: { lagMs: Math.round(loop.mean / 1e6 * 10) / 10, maxMs: Math.round(loop.max / 1e6) },
      websocket: { connections: hub.wsCount(), users: hub.byUser.size },
      database: { kind: dbKind(), ok: p.ok, pingMs: p.ms, avgMs10m: dbAvg, failures10m: recent.filter((s) => !s.ok).length, sizeBytes: size, limitBytes: dbKind() === 'PostgreSQL' ? 512 * 1024 * 1024 : null },
      api: { last5m: apiWindow(5), last60m: apiWindow(60) },
      // Этих метрик у процесса нет: Render и Neon отдают их только в своих панелях
      unavailable: ['Загрузка CPU инстанса Render', 'Трафик Render', 'Использование compute-времени Neon', 'Количество подключений Neon'],
    };
  }

  // ---------- оповещения ----------
  async function raise(dedupe, level, kind, message) {
    const open = await db.get('SELECT id, level, hits, created_at FROM admin_alerts WHERE dedupe = ? AND acked_at IS NULL ORDER BY id DESC LIMIT 1', [dedupe]);
    const now = nowIso();
    if (open) {
      await db.run('UPDATE admin_alerts SET hits = hits + 1, updated_at = ?, level = ?, message = ? WHERE id = ?', [now, rank(level) > rank(open.level) ? level : open.level, message, open.id]);
      return open.id;
    }
    await db.run('INSERT INTO admin_alerts (dedupe, level, kind, message, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [dedupe, level, kind, message, now, now]);
    events?.log({ type: 'alert_raised', level: level === 'critical' ? 'critical' : level === 'warning' ? 'warning' : 'info', code: kind, summary: message });
    return null;
  }
  /** Условие больше не выполняется — закрываем автоматически (системой), чтобы панель не засорялась. */
  async function resolveAuto(dedupe) {
    await db.run(`UPDATE admin_alerts SET acked_at = ?, updated_at = ? WHERE dedupe = ? AND acked_at IS NULL AND acked_by IS NULL`, [nowIso(), nowIso(), dedupe]);
  }
  const cnt = async (sql, p) => Number((await db.get(sql, p))?.n ?? 0);

  /** Проверка правил. Вызывается из фоновой задачи раз в минуту; каждый запрос — по индексам. */
  async function evaluate() {
    const out = [];
    const rule = async (dedupe, kind, cond, level, msg) => {
      if (cond) { await raise(dedupe, level, kind, msg); out.push(kind); } else await resolveAuto(dedupe);
    };
    const since10 = iso(10 * MIN);
    // 1. подбор паролей
    const fails = await cnt(`SELECT COUNT(*) AS n FROM event_log WHERE type = 'audit:login_failed' AND created_at > ?`, [since10]);
    await rule('login_fails', 'login_failures', fails >= 10, fails >= 30 ? 'critical' : 'warning', `Много неудачных входов: ${fails} за 10 минут.`);
    const topIp = await db.get(`SELECT ip, COUNT(*) AS n FROM event_log WHERE type = 'audit:login_failed' AND created_at > ? AND ip IS NOT NULL AND ip != 'ip-removed' GROUP BY ip ORDER BY n DESC LIMIT 1`, [since10]);
    await rule('login_fails_ip', 'login_failures_one_ip', Number(topIp?.n) >= 8, 'warning', `Один адрес сделал ${topIp?.n} неудачных входов за 10 минут (адрес — в журнале событий, фильтр по типу «audit:login_failed»).`);
    // 2. подозрительные сеансы: много новых устройств у одного пользователя
    const dev = await db.get(`SELECT admin_id, user_id, COUNT(*) AS n FROM event_log WHERE type = 'audit:login_new_device' AND created_at > ? GROUP BY user_id, admin_id ORDER BY n DESC LIMIT 1`, [iso(60 * MIN)]);
    await rule('susp_sessions', 'suspicious_sessions', Number(dev?.n) >= 3, 'warning', `Подозрительные сеансы: ${dev?.n} входов с новых устройств у одного аккаунта за час.`);
    // 3. массовые ошибки звонков
    const callsAll = await cnt(`SELECT COUNT(*) AS n FROM event_log WHERE type = 'call_ended' AND created_at > ?`, [since10]);
    const callsBad = await cnt(`SELECT COUNT(*) AS n FROM event_log WHERE type = 'call_ended' AND result = 'error' AND created_at > ?`, [since10]);
    await rule('call_errors', 'call_failures', callsBad >= 5 && callsBad / Math.max(1, callsAll) >= 0.5, callsBad >= 15 ? 'critical' : 'warning', `Массовые ошибки звонков: ${callsBad} из ${callsAll} за 10 минут завершились ошибкой.`);
    // 4. Neon / база данных
    const recent = dbSamples.filter((s) => Date.now() - s.at < 5 * MIN);
    const bad = recent.filter((s) => !s.ok).length;
    const slow = recent.filter((s) => s.ok && s.ms > 1500).length;
    await rule('db_down', 'db_unavailable', bad >= 2, 'critical', `Нет ответа базы данных: ${bad} неудачных проверок за 5 минут.`);
    await rule('db_slow', 'db_slow', slow >= 3 && bad < 2, 'warning', `База данных отвечает медленно: ${slow} проверок дольше 1,5 с за 5 минут.`);
    // 5. состояние сервера (то, что процесс может измерить сам; внешний uptime-монитор — отдельно)
    const mem = process.memoryUsage();
    const heapPct = mem.heapTotal ? mem.heapUsed / mem.heapTotal : 0;
    const lag = Math.round(loop.mean / 1e6);
    await rule('srv_load', 'server_overload', mem.rss > 0.85 * os.totalmem() || lag > 1000 || (heapPct > 0.95 && mem.heapTotal > 200 * 1048576), 'critical', `Сервер перегружен: память ${Math.round(mem.rss / 1048576)} МБ, задержка цикла событий ${lag} мс.`);
    const api5 = apiWindow(5);
    await rule('api_5xx', 'api_errors', api5.errors5xx >= 10, 'warning', `Много ошибок API: ${api5.errors5xx} ответов 5xx за 5 минут.`);
    loop.reset();
    // 6. подозрительные действия администраторов
    const adm = await db.get(`SELECT admin_id, COUNT(*) AS n FROM event_log WHERE admin_id IS NOT NULL AND created_at > ? GROUP BY admin_id ORDER BY n DESC LIMIT 1`, [since10]);
    await rule('admin_burst', 'admin_activity', Number(adm?.n) >= 40, 'warning', `Необычно много действий одного администратора: ${adm?.n} за 10 минут.`);
    const roles = await cnt(`SELECT COUNT(*) AS n FROM event_log WHERE type IN ('audit:admin_role', 'audit:role_perms_changed') AND created_at > ?`, [since10]);
    await rule('admin_roles', 'role_changes', roles >= 3, 'critical', `Серия изменений ролей и прав: ${roles} за 10 минут.`);
    // 7. необычное число регистраций
    const hour = await cnt(`SELECT COUNT(*) AS n FROM event_log WHERE type = 'audit:register' AND created_at > ?`, [iso(60 * MIN)]);
    const day = await cnt(`SELECT COUNT(*) AS n FROM event_log WHERE type = 'audit:register' AND created_at > ? AND created_at <= ?`, [iso(25 * 60 * MIN), iso(60 * MIN)]);
    const avg = day / 24;
    await rule('reg_spike', 'registrations_spike', hour >= 10 && hour >= avg * 4, hour >= 30 ? 'critical' : 'warning', `Необычно много регистраций: ${hour} за час (в среднем ${avg.toFixed(1)} в час).`);
    // 8. переполнение журнала и хранилища
    const sz = await events.size();
    const pct = sz.rows / sz.maxRows;
    await rule('log_full', 'log_overflow', pct >= 0.8, pct >= 0.95 ? 'critical' : 'warning', `Журнал событий заполнен на ${Math.round(pct * 100)}% (${sz.rows} из ${sz.maxRows}); старые записи будут автоматически удалены.`);
    const dbs = await dbSize();
    await rule('storage_full', 'storage_overflow', dbs != null && dbs >= softLimitBytes, dbs != null && dbs >= 0.97 * 512 * 1048576 ? 'critical' : 'warning', `База данных занимает ${dbs != null ? Math.round(dbs / 1048576) : '?'} МБ из 512 МБ (лимит бесплатного плана Neon).`);
    return out;
  }

  async function list({ open = true, limit = 100 } = {}) {
    const rows = await db.all(`SELECT * FROM admin_alerts ${open ? 'WHERE acked_at IS NULL' : ''} ORDER BY id DESC LIMIT ?`, [Math.min(Number(limit) || 100, 300)]);
    return rows.map((r) => ({ id: r.id, level: r.level, kind: r.kind, message: r.message, createdAt: r.created_at, updatedAt: r.updated_at, hits: Number(r.hits), ackedBy: r.acked_by, ackedAt: r.acked_at }));
  }
  async function ack(id, adminId) {
    const r = await db.run('UPDATE admin_alerts SET acked_at = ?, acked_by = ? WHERE id = ? AND acked_at IS NULL', [nowIso(), adminId, id]);
    return (r.changes || 0) > 0;
  }
  const openCount = async () => {
    const rows = await db.all('SELECT level, COUNT(*) AS n FROM admin_alerts WHERE acked_at IS NULL GROUP BY level');
    const o = { info: 0, warning: 0, critical: 0 };
    for (const r of rows) o[r.level] = Number(r.n);
    return o;
  };

  // ---------- звонки ----------
  async function callStats(days = 7) {
    const since = iso(days * 86400_000);
    const rows = await db.all(`SELECT status, COUNT(*) AS n FROM call_history WHERE started_at > ? GROUP BY status`, [since]);
    const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
    const total = Object.values(by).reduce((a, b) => a + b, 0);
    const avg = await db.get(`SELECT AVG(connect_ms) AS ms, AVG(duration_sec) AS d FROM call_history WHERE started_at > ? AND status = 'completed' AND connect_ms IS NOT NULL`, [since]);
    const codes = await db.all(`SELECT COALESCE(fail_code, end_reason, 'unknown') AS code, COUNT(*) AS n FROM call_history WHERE started_at > ? AND status IN ('failed') GROUP BY COALESCE(fail_code, end_reason, 'unknown') ORDER BY n DESC LIMIT 8`, [since]);
    const live = calls.liveStats();
    return {
      days, live, total, byStatus: by,
      successful: by.completed || 0, failed: by.failed || 0, missed: (by.missed || 0) + (by.cancelled || 0), declined: by.declined || 0, busy: by.busy || 0,
      successRate: total ? Math.round(((by.completed || 0) / total) * 1000) / 10 : null,
      avgConnectMs: avg?.ms != null ? Math.round(Number(avg.ms)) : null,
      avgDurationSec: avg?.d != null ? Math.round(Number(avg.d)) : null,
      topFailures: codes.map((c) => ({ code: c.code, n: Number(c.n) })),
      note: 'Содержимое звонков не записывается и администраторам недоступно; здесь только счётчики и коды ошибок.',
    };
  }

  return { apiStats, system, pingDb, evaluate, raise, list, ack, openCount, callStats, dbSamples: () => [...dbSamples], stop: () => loop.disable() };
}
