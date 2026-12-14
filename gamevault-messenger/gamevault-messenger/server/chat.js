import { nowIso } from './util.js';

// Общие операции над чатами. Все функции принимают db или транзакцию t (одинаковый интерфейс).

export const dmKey = (a, b) => `${Math.min(a, b)}:${Math.max(a, b)}`;

export async function getMember(t, convId, userId) {
  return t.get('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [convId, userId]);
}

export async function memberIds(t, convId) {
  return (await t.all('SELECT user_id FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at, user_id', [convId])).map((r) => r.user_id);
}

/** Следующий порядковый номер сообщения в чате (атомарно). */
export async function nextSeq(t, convId) {
  const row = await t.get('UPDATE conversations SET last_seq = last_seq + 1, last_message_at = ? WHERE id = ? RETURNING last_seq', [nowIso(), convId]);
  return row.last_seq;
}

/**
 * Убрать участника из группы. Если владельца не осталось — им становится старший администратор или самый старший участник.
 * Если участников не осталось — группа удаляется. Возвращает оставшихся участников.
 */
export async function removeMember(t, convId, userId) {
  await t.run('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [convId, userId]);
  // Сервер перестаёт хранить и отдавать конверты ушедшего участника (повторное добавление не вернёт старую историю)
  await t.run(
    'DELETE FROM message_envelopes WHERE recipient_id = ? AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)',
    [userId, convId]
  );
  const rest = await t.all('SELECT user_id, role FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at, user_id', [convId]);
  if (!rest.length) {
    await t.run('DELETE FROM conversations WHERE id = ?', [convId]);
    return [];
  }
  if (!rest.some((m) => m.role === 'owner')) {
    // Владелец ушёл: права переходят старшему администратору, а если их нет — самому старшему участнику
    const heir = rest.find((m) => m.role === 'admin') || rest[0];
    await t.run(`UPDATE conversation_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?`, [convId, heir.user_id]);
  }
  return rest.map((r) => r.user_id);
}

/** Все пользователи, которым нужно сообщить об изменениях в чате. */
export const audience = memberIds;

/** Все, кто делит с пользователем хотя бы один чат, или добавил его в контакты (для уведомлений об изменении профиля/ключа). */
export async function sharedAudience(t, userId) {
  const rows = await t.all(
    `SELECT DISTINCT m2.user_id AS id FROM conversation_members m1
       JOIN conversation_members m2 ON m1.conversation_id = m2.conversation_id
      WHERE m1.user_id = ? AND m2.user_id != ?
     UNION
     SELECT owner_id AS id FROM contacts WHERE contact_id = ?`,
    [userId, userId, userId]
  );
  return rows.map((r) => r.id);
}
