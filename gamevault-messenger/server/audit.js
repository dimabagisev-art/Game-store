import crypto from 'node:crypto';
import { nowIso } from './util.js';

const cut = (v, n = 500) => (v == null ? null : (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, n));
export const IP_REMOVED = 'ip-removed';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Журнал событий. Записи связаны хеш-цепочкой: hash = SHA-256(prev_hash | поля записи).
 * Правка или удаление записи «в середине» ломает цепочку, и verify() это покажет.
 * В журнале нет функций правки и удаления записей — только добавление. Единственное исключение — redactIps(): по истечении срока хранения
 * IP-адрес в записи заменяется пометкой IP_REMOVED. Начиная с версии хеша 2 IP в хеш не входит, поэтому проверка цепочки продолжает работать.
 * Правило: НИКОГДА не передавать сюда пароли, токены, тексты сообщений и ключи — только идентификаторы и коды событий.
 */
export function createAudit(db) {
  let last = undefined; // последний hash
  let chain = Promise.resolve();

  const fields = (prev, r) => [prev || '', r.created_at, r.actor_id ?? '', r.event, r.target ?? '', r.ip ?? '', r.meta ?? '',
    r.old_value ?? '', r.new_value ?? '', r.reason ?? ''];
  // версия 1 — IP входит в хеш (старые записи); версия 2 — IP в хеш не входит
  const calc = (prev, r, v = 2) => {
    const f = fields(prev, r);
    if (v >= 2) f[5] = '';
    return sha(f.join('\u001f'));
  };
  let upgraded = false;

  /** Одноразовый перевод старых записей (версия 1) на версию 2: проверяем цепочку, и только если она цела — пересчитываем хеши. */
  async function upgrade() {
    if (upgraded) return;
    const rows = await db.all(
      `SELECT id, created_at, actor_id, event, target, ip, meta, old_value, new_value, reason, prev_hash, hash, hash_v FROM audit_log WHERE hash IS NOT NULL ORDER BY id`
    );
    if (!rows.some((r) => Number(r.hash_v) === 1)) { upgraded = true; return; }
    let prev = null;
    for (const r of rows) {
      if ((r.prev_hash || null) !== prev || calc(prev, r, Number(r.hash_v)) !== r.hash) { upgraded = true; return; } // цепочка уже нарушена — не «лечим» её молча
      prev = r.hash;
    }
    await db.tx(async (t) => {
      let p = null;
      for (const r of rows) {
        const h2 = calc(p, r, 2);
        await t.run('UPDATE audit_log SET prev_hash = ?, hash = ?, hash_v = 2 WHERE id = ?', [p, h2, r.id]);
        p = h2;
      }
    });
    last = undefined;
    upgraded = true;
  }

  async function write({ actor = null, event, target = null, ip = null, meta = null, old = null, next = null, reason = null }) {
    await upgrade();
    if (last === undefined) {
      const row = await db.get('SELECT hash FROM audit_log WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1');
      last = row?.hash || null;
    }
    const r = {
      created_at: nowIso(), actor_id: actor, event, target: target == null ? null : String(target), ip,
      meta: cut(meta), old_value: cut(old), new_value: cut(next), reason: cut(reason, 300),
    };
    const hash = calc(last, r);
    console.log('[audit]', JSON.stringify({ at: r.created_at, actor, event, target: r.target }));
    await db.run(
      `INSERT INTO audit_log (created_at, actor_id, event, target, ip, meta, old_value, new_value, reason, prev_hash, hash, hash_v)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2)`,
      [r.created_at, r.actor_id, r.event, r.target, r.ip, r.meta, r.old_value, r.new_value, r.reason, last, hash]
    );
    last = hash;
  }

  /** Запись сериализуется, чтобы цепочка не ветвилась. Ошибки журнала не должны ломать основной запрос. */
  function audit(entry) {
    try { audit.tap?.(entry); } catch { /* зеркало в журнале событий не должно ломать аудит */ }
    const p = chain.then(() => write(entry)).catch((e) => {
      last = undefined;
      console.error('[audit] не удалось записать событие:', e.message);
    });
    chain = p;
    return p;
  }

  /** Проверка целостности цепочки. Возвращает { ok, checked, brokenAt }. */
  async function verify() {
    await chain.catch(() => {});
    await upgrade();
    const rows = await db.all(
      `SELECT id, created_at, actor_id, event, target, ip, meta, old_value, new_value, reason, prev_hash, hash, hash_v
       FROM audit_log WHERE hash IS NOT NULL ORDER BY id`
    );
    let prev = null;
    for (const r of rows) {
      if ((r.prev_hash || null) !== prev || calc(prev, r, Number(r.hash_v) || 1) !== r.hash) return { ok: false, checked: rows.length, brokenAt: r.id };
      prev = r.hash;
    }
    return { ok: true, checked: rows.length, brokenAt: null };
  }

  /** Удаляет IP из записей старше срока хранения (заменяет пометкой). Возвращает число изменённых записей. */
  async function redactIps(cutoffIso) {
    await chain.catch(() => {});
    await upgrade();
    const r = await db.run(`UPDATE audit_log SET ip = ? WHERE ip IS NOT NULL AND ip != ? AND created_at < ? AND hash_v = 2`, [IP_REMOVED, IP_REMOVED, cutoffIso]);
    return r.changes || 0;
  }

  audit.verify = verify;
  audit.redactIps = redactIps;
  audit.flush = () => chain;
  return audit;
}
