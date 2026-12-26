import {bindBanDevices} from './access.js';
import { HttpError, nowIso } from './util.js';

export const KINDS = ['ban', 'mute', 'warn', 'spam'];
export const DURATIONS = { '5m': 5 * 60e3, '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, permanent: null };

/**
 * Наказания: ban (аккаунт заблокирован), mute (нельзя отправлять сообщения),
 * spam (спам-блок: нельзя писать новым людям, приглашать в группы, слать ссылки; медленный режим), warn (предупреждение).
 * Действие определяется по expires_at при каждой проверке — обойти повторным входом нельзя, а срок истекает сам.
 */
export function createSanctions({ db, hub }) {
  const activeSql = `revoked_at IS NULL AND kind != 'warn' AND (expires_at IS NULL OR expires_at > ?)`;

  async function notice(userId, kind, data) {
    await db.run('INSERT INTO notices (user_id, kind, data, created_at) VALUES (?, ?, ?, ?)', [userId, kind, JSON.stringify(data), nowIso()]);
    hub?.emit([userId], { t: 'notice', kind });
  }

  /** duration — ключ из DURATIONS; для автоматических наказаний можно передать ms напрямую. */
  async function issue({ userId, kind, reason, duration, ms: customMs, by = null, source = 'manual', reportId = null, rules=[], ownerOnly=false }) {
    if (!KINDS.includes(kind)) throw new HttpError(400, 'Неизвестный тип наказания.', 'kind');
    if (customMs == null && !Object.hasOwn(DURATIONS, duration) && kind !== 'warn') throw new HttpError(400, 'Неверный срок.', 'duration');
    const ms = kind === 'warn' ? null : customMs ?? DURATIONS[duration];
    const now = Date.now();
    const expires = kind === 'warn' || ms == null ? null : new Date(now + ms).toISOString();
    const row = await db.tx(async tx=>{
      if(kind==='ban'){
        if(by!=null && Number(by)===Number(userId)) throw new HttpError(403,'Нельзя применить это действие к самому себе.');
        const target=await tx.get('SELECT role FROM users WHERE id=?',[userId]);
        if(target?.role==='owner') throw new HttpError(403,'Владельца трогать нельзя.');
      }
      const entry=await tx.get(
      `INSERT INTO sanctions (user_id, kind, reason, source, created_by, created_at, expires_at, report_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [userId, kind, reason, source, by, new Date(now).toISOString(), expires, reportId]
    );
      if(kind==='ban'){
        entry.devices=await bindBanDevices(tx,entry.id,userId,new Date(now).toISOString(),expires,ownerOnly);
        for(const r of rules) await tx.run('INSERT INTO access_rules(sanction_id,kind,tag,until_at) VALUES(?,?,?,?)',
          [entry.id,r.kind,r.value,expires && expires<r.limit?expires:r.limit]);
        await tx.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
      }
      return entry;
    });
    if (kind === 'ban') {
      hub?.disconnectUser(userId);
      if(row.devices.length || rules.length) hub?.disconnectLinked(new Set([...row.devices,...rules.map(r=>r.value)]));
    }
    await notice(userId, kind === 'warn' ? 'warning' : 'sanction', { id: row.id, kind, reason, expiresAt: expires });
    return { id: row.id, expiresAt: expires, deviceCount:row.devices?.length };
  }

  async function revoke(id, by, note) {
    const s = await db.get('SELECT id, user_id, kind, revoked_at FROM sanctions WHERE id = ?', [id]);
    if (!s) throw new HttpError(404, 'Наказание не найдено.');
    if(s.kind==='ban'){
      if(Number(by)===Number(s.user_id)) throw new HttpError(403,'Нельзя снять наказание с самого себя.');
      const target=await db.get('SELECT role FROM users WHERE id=?',[s.user_id]);
      if(target?.role==='owner') throw new HttpError(403,'Владельца трогать нельзя.');
    }
    if (s.revoked_at) throw new HttpError(409, 'Наказание уже отменено.');
    await db.run('UPDATE sanctions SET revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE id = ?', [nowIso(), by, note, id]);
    await notice(s.user_id, 'sanction_revoked', { id: s.id, kind: s.kind });
    return s;
  }

  /** Активные ограничения пользователя: { ban, mute, spam } — строки или null. */
  async function active(userId) {
    const rows = await db.all(
      `SELECT id, kind, reason, expires_at, created_at FROM sanctions WHERE user_id = ? AND ${activeSql} ORDER BY id DESC`,
      [userId, nowIso()]
    );
    const out = { ban: null, mute: null, spam: null };
    for (const r of rows) if (!out[r.kind]) out[r.kind] = r;
    return out;
  }

  const shape = (s) => s && { id: s.id, kind: s.kind, reason: s.reason, expiresAt: s.expires_at, createdAt: s.created_at };

  async function history(userId) {
    return db.all(
      `SELECT s.id, s.kind, s.reason, s.source, s.created_by, s.created_at, s.expires_at, s.revoked_at, s.revoked_by, s.revoke_reason, u.username AS by_username
       FROM sanctions s LEFT JOIN users u ON u.id = s.created_by WHERE s.user_id = ? ORDER BY s.id DESC LIMIT 100`,
      [userId]
    );
  }

  return { issue, revoke, active, history, shape, notice };
}
