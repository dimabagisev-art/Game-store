import crypto from 'node:crypto';
import { nowIso } from './util.js';
import { IP_REMOVED } from './audit.js';

/**
 * Журнал системных событий (ADMIN PANEL 2.0).
 *
 * Отличие от audit_log (журнал действий пользователей и администраторов): здесь ещё и технические события — звонки, ошибки WebSocket,
 * базы данных и API, загрузки файлов, попытки несанкционированного доступа. Таблицы независимы, у каждой своя хеш-цепочка.
 *
 * Что НЕ пишется никогда: пароли, токены, ключи, тексты сообщений, содержимое звонков и файлов. summary проходит через scrub(),
 * а вызывающий код передаёт только идентификаторы и коды.
 *
 * Защита:
 *  - запись только добавляется; в API нет правки и удаления; каждая запись хранит SHA-256 от предыдущей (verify());
 *  - IP не входит в хеш, поэтому через 90 дней его можно необратимо заменить пометкой «ip-removed», не ломая цепочку;
 *  - от переполнения: лимит частоты одинаковых событий и потолок числа записей (старые удаляются с контрольной точкой, цепочка остаётся проверяемой);
 *  - чтение и экспорт самого журнала фиксируются в audit_log (в роутере).
 */

export const LEVELS = ['info', 'warning', 'error', 'critical'];
export const LEVEL_RANK = Object.fromEntries(LEVELS.map((l, i) => [l, i]));
export const RESULTS = ['ok', 'fail', 'denied', 'error'];

// IP нужен только для событий безопасности — для остальных не сохраняем
const IP_TYPES = /^(login|logout|register|auth|password|recovery|session|unauthorized|forbidden|suspicious|admin|account|ws_auth|rate_limit|sanction|spam|2fa)/;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const SECRET_RE = /(authorization|bearer|password|passwd|pin|token|secret|cookie|private[_ -]?key|credential|session)\s*[:=]\s*\S+/gi;
const AUTH_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]+/gi;
const LONG_B64_RE = /[A-Za-z0-9+/_-]{80,}={0,2}/g;

/** Убирает из текста всё, что похоже на секрет, и обрезает длину. */
export function scrub(v, max = 300) {
  if (v == null) return null;
  const s = (typeof v === 'string' ? v : JSON.stringify(v)).replace(AUTH_RE, '[скрыто]').replace(SECRET_RE, '$1=[скрыто]').replace(LONG_B64_RE, '[данные скрыты]');
  return s.slice(0, max);
}

/** Краткое описание устройства из User-Agent: «Chrome · Android · mobile». Полный User-Agent не сохраняется. */
export function deviceOf(ua) {
  if (!ua || typeof ua !== 'string') return null;
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /(Chrome|CriOS)\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /node|undici|curl/i.test(ua) ? 'script' : 'other';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'other';
  const kind = /Mobile|Android|iPhone/.test(ua) ? 'mobile' : 'desktop';
  return `${br} · ${os} · ${kind}`;
}

export function createEventLog({ db, cfg = {} }) {
  const maxRows = cfg.eventLog?.maxRows ?? 200_000;
  const floodLimit = cfg.eventLog?.floodPerMin ?? 60;
  let last; // hash последней записи (undefined — ещё не читали)
  let chain = Promise.resolve();
  const flood = new Map(); // ключ -> { n, at, dropped }
  let writes = 0;

  const calc = (prev, r) =>
    sha([prev || '', r.event_id, r.created_at, r.type, r.level, r.user_id ?? '', r.admin_id ?? '', r.result, r.code ?? '', r.summary ?? '', r.ref_id ?? '', r.device ?? ''].join('\u001f'));

  async function write(e) {
    if (last === undefined) {
      const row = await db.get('SELECT hash FROM event_log WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1');
      last = row?.hash || null;
    }
    const r = {
      event_id: crypto.randomUUID(), created_at: nowIso(), type: String(e.type).slice(0, 48), level: LEVELS.includes(e.level) ? e.level : 'info',
      user_id: Number.isInteger(e.userId) ? e.userId : null, admin_id: Number.isInteger(e.adminId) ? e.adminId : null,
      ip: e.ip && IP_TYPES.test(String(e.type).replace(/^audit:/, '')) ? String(e.ip).slice(0, 64) : null, device: e.device ? String(e.device).slice(0, 80) : null,
      result: RESULTS.includes(e.result) ? e.result : 'ok', code: e.code ? String(e.code).slice(0, 40) : null,
      summary: scrub(e.summary), ref_id: e.refId == null ? null : String(e.refId).slice(0, 64),
    };
    const hash = calc(last, r);
    await db.run(
      `INSERT INTO event_log (event_id, created_at, type, level, user_id, admin_id, ip, device, result, code, summary, ref_id, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.event_id, r.created_at, r.type, r.level, r.user_id, r.admin_id, r.ip, r.device, r.result, r.code, r.summary, r.ref_id, last, hash]
    );
    last = hash;
    if (++writes % 500 === 0) prune().catch((err) => console.error('[eventlog] prune:', err.message));
    return r;
  }

  /**
   * Записать событие. Ошибки журнала не должны ломать основной запрос.
   * Одинаковые события (тип + IP/пользователь) не чаще floodLimit в минуту — остальные считаются и записываются одной сводной записью.
   */
  function log(e) {
    const key = `${e.type}|${e.ip || e.userId || ''}`;
    const now = Date.now();
    let f = flood.get(key);
    if (!f || now - f.at > 60_000) {
      const dropped = f?.dropped || 0;
      f = { n: 0, at: now, dropped: 0 };
      flood.set(key, f);
      if (flood.size > 5000) for (const [k, v] of flood) if (now - v.at > 60_000) flood.delete(k);
      if (dropped) e = { ...e, summary: `${e.summary || ''} (+${dropped} подавлено за прошлую минуту)` };
    }
    if (++f.n > floodLimit) { f.dropped++; return chain; }
    const p = chain.then(() => write(e)).catch((err) => { last = undefined; console.error('[eventlog] не удалось записать:', err.message); });
    chain = p;
    return p;
  }

  /** Запись из Express-запроса: IP и устройство берём из req. */
  const fromReq = (req, e) => log({ ip: req?.ip, device: deviceOf(req?.get?.('user-agent')), userId: req?.user?.id, ...e });

  /** Подключиться к журналу действий: каждое событие audit() дублируется здесь (без полей old/new/meta, они могут быть чувствительными). */
  function attachAudit(audit) {
    const WARN = /(failed|blocked|denied|ban|mute|spam|frozen|locked|suspicious)/;
    audit.tap = (en) => {
      const level = WARN.test(en.event) ? 'warning' : 'info';
      const result = /(failed|denied)/.test(en.event) ? 'fail' : /blocked|locked/.test(en.event) ? 'denied' : 'ok';
      const isAdmin = /^(admin|sanction|role_|economy_|gift_|news_|verify|gvam|nft)/.test(en.event);
      log({ type: `audit:${en.event}`.slice(0, 48), level, userId: isAdmin ? (Number.isInteger(Number(en.target)) && en.event.startsWith('sanction') ? Number(en.target) : null) : en.actor, adminId: isAdmin ? en.actor : null, ip: en.ip, result, summary: `${en.event}${en.target != null ? ` → ${en.target}` : ''}` });
    };
  }

  // ---------- чтение ----------
  function where(f) {
    const w = []; const p = [];
    if (f.type) { if (f.type.endsWith('*')) { w.push('type LIKE ?'); p.push(f.type.slice(0, -1).replace(/[%_]/g, '') + '%'); } else { w.push('type = ?'); p.push(f.type); } }
    if (f.level) { w.push('level = ?'); p.push(f.level); }
    if (f.minLevel) { const ls = LEVELS.filter((l) => LEVEL_RANK[l] >= LEVEL_RANK[f.minLevel]); w.push(`level IN (${ls.map(() => '?').join(',')})`); p.push(...ls); }
    if (Number.isInteger(f.userId)) { w.push('(user_id = ? OR admin_id = ?)'); p.push(f.userId, f.userId); }
    if (f.ip) { w.push('ip = ?'); p.push(f.ip); }
    if (f.result) { w.push('result = ?'); p.push(f.result); }
    if (f.from) { w.push('created_at >= ?'); p.push(f.from); }
    if (f.to) { w.push('created_at <= ?'); p.push(f.to); }
    if (f.q) { w.push('(summary LIKE ? OR code LIKE ? OR type LIKE ? OR ref_id = ?)'); const like = `%${f.q.replace(/[%_\\]/g, '')}%`; p.push(like, like, like, f.q); }
    if (Number.isInteger(f.before)) { w.push('id < ?'); p.push(f.before); }
    return { sql: w.length ? 'WHERE ' + w.join(' AND ') : '', p };
  }
  const shape = (r, { withIp }) => ({
    id: r.id, eventId: r.event_id, at: r.created_at, type: r.type, level: r.level, userId: r.user_id, adminId: r.admin_id,
    ip: withIp ? r.ip : undefined, device: r.device, result: r.result, code: r.code, summary: r.summary, refId: r.ref_id,
  });

  /** Постраничный список (keyset по id — без OFFSET, работает быстро на большом журнале). */
  async function query(f, { limit = 50, withIp = false } = {}) {
    await chain.catch(() => {});
    const lim = Math.min(Math.max(Math.trunc(Number(limit) || 50), 1), 500);
    const { sql, p } = where(f);
    const rows = await db.all(`SELECT * FROM event_log ${sql} ORDER BY id DESC LIMIT ?`, [...p, lim + 1]);
    const more = rows.length > lim;
    const items = rows.slice(0, lim).map((r) => shape(r, { withIp }));
    return { items, next: more ? items[items.length - 1].id : null };
  }
  async function one(id, { withIp = false } = {}) {
    const r = await db.get('SELECT * FROM event_log WHERE id = ? OR event_id = ?', [Number.isInteger(Number(id)) ? Number(id) : -1, String(id)]);
    return r ? { ...shape(r, { withIp }), hash: r.hash, prevHash: r.prev_hash } : null;
  }
  async function count(f = {}) {
    const { sql, p } = where(f);
    return Number((await db.get(`SELECT COUNT(*) AS n FROM event_log ${sql}`, p)).n);
  }
  async function types() {
    const rows = await db.all('SELECT type, COUNT(*) AS n FROM event_log GROUP BY type ORDER BY n DESC LIMIT 100');
    return rows.map((r) => ({ type: r.type, n: Number(r.n) }));
  }

  // ---------- целостность ----------
  async function verify() {
    await chain.catch(() => {});
    const cp = await db.get('SELECT last_hash FROM event_log_checkpoints ORDER BY id DESC LIMIT 1');
    let prev = cp ? cp.last_hash : null;
    let checked = 0; let after = 0;
    for (;;) {
      const rows = await db.all(`SELECT * FROM event_log WHERE id > ? ORDER BY id LIMIT 1000`, [after]);
      if (!rows.length) break;
      for (const r of rows) {
        if ((r.prev_hash || null) !== (prev || null) || calc(prev, r) !== r.hash) return { ok: false, checked, brokenAt: r.id };
        prev = r.hash; checked++; after = r.id;
      }
    }
    return { ok: true, checked, brokenAt: null };
  }

  // ---------- хранение ----------
  /** IP старше cutoff заменяется пометкой (необратимо). Хеш цепочки от IP не зависит. */
  async function redactIps(cutoffIso) {
    await chain.catch(() => {});
    const r = await db.run(`UPDATE event_log SET ip = ? WHERE ip IS NOT NULL AND ip != ? AND created_at < ?`, [IP_REMOVED, IP_REMOVED, cutoffIso]);
    return r.changes || 0;
  }

  /** Защита от переполнения: если записей больше потолка, удаляем самые старые (до 90% потолка) и ставим контрольную точку. */
  async function prune() {
    await chain.catch(() => {});
    const total = Number((await db.get('SELECT COUNT(*) AS n FROM event_log')).n);
    if (total <= maxRows) return 0;
    const drop = total - Math.floor(maxRows * 0.9);
    const edge = await db.get('SELECT id, hash FROM event_log ORDER BY id LIMIT 1 OFFSET ?', [drop - 1]);
    if (!edge) return 0;
    await db.tx(async (t) => {
      await t.run('DELETE FROM event_log WHERE id <= ?', [edge.id]);
      await t.run('INSERT INTO event_log_checkpoints (created_at, upto_id, last_hash, removed) VALUES (?, ?, ?, ?)', [nowIso(), edge.id, edge.hash, drop]);
    });
    return drop;
  }

  const size = async () => ({ rows: Number((await db.get('SELECT COUNT(*) AS n FROM event_log')).n), maxRows });

  return { log, fromReq, attachAudit, query, one, count, types, verify, redactIps, prune, size, flush: () => chain, maxRows };
}
