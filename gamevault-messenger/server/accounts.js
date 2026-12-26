import { nowIso } from './util.js';
import { removeMember } from './chat.js';

/**
 * Удаление аккаунта с анонимизацией (используется и пользователем, и администратором).
 * Что стирается: email, пароль, имя, описание, аватар, сессии, токены, контакты, блокировки, резервная копия ключей,
 * зашифрованные конверты, адресованные этому пользователю, участие в группах и «Избранное».
 * Что остаётся: публичные ключи (чтобы собеседники могли проверить старые сообщения) и сообщения, которые он отправил
 * собеседникам (они зашифрованы и принадлежат переписке собеседников). Имя заменяется на «Удалённый аккаунт».
 * Возвращает список чатов, участники которых должны получить уведомление.
 */
export async function deleteAccount(db, userId) {
  const affected = new Set();
  await db.tx(async (t) => {
    await t.run('DELETE FROM chess_games WHERE white_id = ? OR black_id = ?', [userId, userId]);
    await t.run('DELETE FROM chess_ratings WHERE user_id = ?', [userId]);
    await t.run('DELETE FROM chess_drills WHERE user_id = ?', [userId]);
    const groups = await t.all(
      `SELECT c.id FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = ? AND c.kind = 'group'`,
      [userId]
    );
    for (const g of groups) for (const uid of await removeMember(t, g.id, userId)) affected.add(uid);

    const dms = await t.all(
      `SELECT c.id FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = ? AND c.kind = 'dm'`,
      [userId]
    );
    for (const d of dms) {
      for (const m of await t.all('SELECT user_id FROM conversation_members WHERE conversation_id = ?', [d.id])) {
        if (m.user_id !== userId) affected.add(m.user_id);
      }
    }
    await t.run(`DELETE FROM conversations WHERE kind = 'saved' AND id IN (SELECT conversation_id FROM conversation_members WHERE user_id = ?)`, [userId]);
    await t.run('DELETE FROM message_envelopes WHERE recipient_id = ?', [userId]);
    await t.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
    await t.run('DELETE FROM email_tokens WHERE user_id = ?', [userId]);
    await t.run('DELETE FROM contacts WHERE owner_id = ? OR contact_id = ?', [userId, userId]);
    await t.run('DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?', [userId, userId]);
    await t.run('DELETE FROM key_backups WHERE user_id = ?', [userId]);
    const name = `deleted_${userId}`;
    await t.run(
      `UPDATE users SET email = NULL, username = ?, username_lc = ?, display_name = 'Удалённый аккаунт', password_hash = NULL,
              verified_phone_tag = NULL, chess_region = NULL, bio = '', status_text = '', avatar = NULL, avatar_type = NULL, avatar_version = 0, status = 'deleted',
              role = 'user', deleted_at = ? WHERE id = ?`,
      [name, name, nowIso(), userId]
    );
  });
  return [...affected];
}
