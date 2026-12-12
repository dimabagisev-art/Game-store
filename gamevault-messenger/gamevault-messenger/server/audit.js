import crypto from 'node:crypto';
import { nowIso } from './util.js';

const cut = (v, n = 500) => (v == null ? null : (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, n));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Журнал событий. Записи связаны хеш-цепочкой: hash = SHA-256(prev_hash | поля записи).
 * Правка или удаление записи «в середине» ломает цепочку, и verify() это покажет.
 * В журнале нет ни одной функции изменения/удаления записей — только добавление.
 * Правило: НИКОГДА не передавать сюда пароли, токены, тексты сообщений и ключи — только идентификаторы и коды событий.
 */
export function createAudit(db) {
  let last = undefined; // последний hash
  let chain = Promise.resolve();

  const calc = (prev, r) => sha([prev || '', r.created_at, r.actor_id ?? '', r.event, r.target ?? '', r.ip ?? '', r.meta ?? '',
    r.old_value ?? '', r.new_value ?? '', r.reason ?? ''].join('\u001f'));

  async function write({ actor = null, event, target = null, ip = null, meta = null, old = null, next = null, reason = null }) {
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
      `INSERT INTO audit_log (created_at, actor_id, event, target, ip, meta, old_value, new_value, reason, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.created_at, r.actor_id, r.event, r.target, r.ip, r.meta, r.old_value, r.new_value, r.reason, last, hash]
    );
    last = hash;
  }

  /** Запись сериализуется, чтобы цепочка не ветвилась. Ошибки журнала не должны ломать основной запрос. */
  function audit(entry) {
    const p = chain.then(() => write(entry)).catch((e) => {
      last = undefined;
      console.error('[audit] не удалось записать событие:', e.message);
    });
    chain = p;
    return p;
  }

  /** Проверка целостности цепочки. Возвращает { ok, checked, brokenAt }. */
  async function verify() {
    const rows = await db.all(
      `SELECT id, created_at, actor_id, event, target, ip, meta, old_value, new_value, reason, prev_hash, hash
       FROM audit_log WHERE hash IS NOT NULL ORDER BY id`
    );
    let prev = null;
    for (const r of rows) {
      if ((r.prev_hash || null) !== prev || calc(prev, r) !== r.hash) return { ok: false, checked: rows.length, brokenAt: r.id };
      prev = r.hash;
    }
    return { ok: true, checked: rows.length, brokenAt: null };
  }

  audit.verify = verify;
  audit.flush = () => chain;
  return audit;
}
