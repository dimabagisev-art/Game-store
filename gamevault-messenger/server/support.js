import { HttpError, bad, nowIso } from './util.js';

/**
 * Чат с поддержкой. ВАЖНО: это НЕ сквозное шифрование — сообщения хранятся на сервере в открытом виде и видны сотрудникам с правом support.reply.
 * Закрытые обращения удаляются через DATA_RETENTION_DAYS (обслуживание). Пользователю об этом сообщает интерфейс.
 */
export function createSupport({ db, hub, audit }) {
  const thr = (t) => ({ id: Number(t.id), userId: Number(t.user_id), subject: t.subject, status: t.status, assignedTo: t.assigned_to == null ? null : Number(t.assigned_to), lastFrom: t.last_from, createdAt: t.created_at, updatedAt: t.updated_at, username: t.username });
  const msg = (m) => ({ id: Number(m.id), kind: m.kind, body: m.body, at: m.created_at, senderId: m.sender_id == null ? null : Number(m.sender_id), sender: m.username || null, role: m.role || null });
  const staffIds = async () => (await db.all(`SELECT id FROM users WHERE role IN ('owner','administrator','moderator','support') AND status = 'active'`)).map((x) => x.id);
  const body = (b) => { b = String(b ?? '').trim(); if (b.length < 1 || b.length > 2000) throw bad('Сообщение: от 1 до 2000 символов.', 'body'); return b; };

  async function open(userId, subject, text) {
    subject = String(subject ?? '').trim();
    if (subject.length < 3 || subject.length > 80) throw bad('Тема: от 3 до 80 символов.', 'subject');
    const n = await db.get(`SELECT COUNT(*) AS n FROM support_threads WHERE user_id = ? AND status = 'open'`, [userId]);
    if (Number(n.n) >= 3) throw new HttpError(409, 'У вас уже есть 3 открытых обращения. Закройте старые.');
    const now = nowIso();
    const t = await db.get(`INSERT INTO support_threads (user_id, subject, status, last_from, created_at, updated_at) VALUES (?, ?, 'open', 'user', ?, ?) RETURNING id`, [userId, subject, now, now]);
    await db.run(`INSERT INTO support_messages (thread_id, sender_id, kind, body, created_at) VALUES (?, ?, 'user', ?, ?)`, [t.id, userId, body(text), now]);
    hub.emit(await staffIds(), { t: 'support', threadId: Number(t.id) });
    return Number(t.id);
  }
  async function mineList(userId) {
    return (await db.all('SELECT * FROM support_threads WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50', [userId])).map(thr);
  }
  async function load(id) { const t = await db.get('SELECT t.*, u.username FROM support_threads t JOIN users u ON u.id = t.user_id WHERE t.id = ?', [Number(id)]); if (!t) throw new HttpError(404, 'Обращение не найдено.'); return t; }
  async function messages(id, staff) {
    const rows = await db.all(`SELECT m.*, u.username, u.role FROM support_messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.thread_id = ? ${staff ? '' : `AND m.kind != 'note'`} ORDER BY m.id LIMIT 500`, [Number(id)]);
    return rows.map(msg);
  }
  async function view(userId, id) { const t = await load(id); if (Number(t.user_id) !== userId) throw new HttpError(404, 'Обращение не найдено.'); return { thread: thr(t), messages: await messages(id, false) }; }
  async function userReply(userId, id, text) {
    const t = await load(id);
    if (Number(t.user_id) !== userId) throw new HttpError(404, 'Обращение не найдено.');
    if (t.status !== 'open') throw new HttpError(409, 'Обращение закрыто. Создайте новое.');
    const cnt = await db.get(`SELECT COUNT(*) AS n FROM support_messages WHERE thread_id = ? AND sender_id = ? AND created_at > ?`, [t.id, userId, new Date(Date.now() - 60_000).toISOString()]);
    if (Number(cnt.n) >= 5) throw new HttpError(429, 'Слишком часто. Подождите минуту.');
    await db.run(`INSERT INTO support_messages (thread_id, sender_id, kind, body, created_at) VALUES (?, ?, 'user', ?, ?)`, [t.id, userId, body(text), nowIso()]);
    await db.run(`UPDATE support_threads SET last_from = 'user', updated_at = ? WHERE id = ?`, [nowIso(), t.id]);
    hub.emit(await staffIds(), { t: 'support', threadId: Number(t.id) });
  }
  async function userClose(userId, id) {
    const r = await db.run(`UPDATE support_threads SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'open'`, [nowIso(), nowIso(), Number(id), userId]);
    if (!r.changes) throw new HttpError(404, 'Открытое обращение не найдено.');
  }
  // ---- сотрудники
  async function staffList(status = 'open', mineOnly = null) {
    const rows = await db.all(`SELECT t.*, u.username FROM support_threads t JOIN users u ON u.id = t.user_id WHERE t.status = ? ${mineOnly ? 'AND t.assigned_to = ?' : ''} ORDER BY CASE t.last_from WHEN 'user' THEN 0 ELSE 1 END, t.updated_at DESC LIMIT 200`, mineOnly ? [status, mineOnly] : [status]);
    return rows.map(thr);
  }
  async function staffView(id) { const t = await load(id); return { thread: thr(t), messages: await messages(id, true) }; }
  async function staffReply(actor, id, text, { note = false } = {}) {
    const t = await load(id);
    if (t.status !== 'open' && !note) throw new HttpError(409, 'Обращение закрыто.');
    await db.run(`INSERT INTO support_messages (thread_id, sender_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)`, [t.id, actor.id, note ? 'note' : 'staff', body(text), nowIso()]);
    if (!note) {
      await db.run(`UPDATE support_threads SET last_from = 'staff', updated_at = ?, assigned_to = COALESCE(assigned_to, ?) WHERE id = ?`, [nowIso(), actor.id, t.id]);
      hub.emit([Number(t.user_id)], { t: 'support', threadId: Number(t.id) });
    }
  }
  async function staffClose(actor, id) {
    const t = await load(id);
    await db.run(`UPDATE support_threads SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?`, [nowIso(), nowIso(), t.id]);
    await audit({ actor: actor.id, event: 'support.close', target: t.id });
    hub.emit([Number(t.user_id)], { t: 'support', threadId: Number(t.id) });
  }
  async function staffAssign(actor, id, to) { const t = await load(id); await db.run('UPDATE support_threads SET assigned_to = ? WHERE id = ?', [to, t.id]); }
  async function purge(days) {
    const cut = new Date(Date.now() - days * 86400_000).toISOString();
    const r = await db.run(`DELETE FROM support_threads WHERE status = 'closed' AND closed_at < ?`, [cut]);
    return r.changes || 0;
  }
  return { open, mineList, view, userReply, userClose, staffList, staffView, staffReply, staffClose, staffAssign, purge };
}
