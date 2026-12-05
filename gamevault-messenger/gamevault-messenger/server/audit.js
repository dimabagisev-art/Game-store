import { nowIso } from './util.js';

/**
 * Журнал событий безопасности. Пишет в таблицу audit_log и в stdout (JSON-строка).
 * Правило: НИКОГДА не передавать сюда пароли, токены, тексты сообщений и ключи — только идентификаторы и коды событий.
 */
export function createAudit(db) {
  return async function audit({ actor = null, event, target = null, ip = null, meta = null }) {
    const row = { at: nowIso(), actor, event, target: target == null ? null : String(target), ip };
    console.log('[audit]', JSON.stringify({ ...row, meta: meta || undefined }));
    try {
      await db.run('INSERT INTO audit_log (created_at, actor_id, event, target, ip, meta) VALUES (?, ?, ?, ?, ?, ?)', [
        row.at, actor, event, row.target, ip, meta ? JSON.stringify(meta).slice(0, 500) : null,
      ]);
    } catch (e) {
      console.error('[audit] не удалось записать событие:', e.message);
    }
  };
}
