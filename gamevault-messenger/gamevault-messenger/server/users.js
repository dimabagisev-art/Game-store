import { HttpError } from './util.js';

/** Профиль «для себя» (содержит email и настройки). */
export function selfShape(u, keyId = null) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    email: u.email,
    role: u.role,
    bio: u.bio,
    statusText: u.status_text,
    avatarUrl: u.avatar_version ? `/api/users/${u.id}/avatar?v=${u.avatar_version}` : null,
    presenceMode: u.presence_mode,
    privacy: { lastSeen: u.privacy_last_seen, message: u.privacy_message, receipts: !!u.privacy_receipts },
    emailVerified: !!u.email_verified_at,
    createdAt: u.created_at,
    keyId,
  };
}

/**
 * Профиль «для других». Учитывает приватность:
 *  - «последний визит» виден по настройке (все / только контакты / никто);
 *  - режим «Невидимка» выглядит как «не в сети».
 * viewer = { id, isContactOf: Set<userId> } — кто смотрит; hub — для онлайн-статуса.
 */
export function publicShape(u, { viewerId, contactOfIds = new Set(), myContactIds = new Set(), hub, blockedIds = new Set() }) {
  const deleted = u.status === 'deleted';
  const invisible = u.presence_mode === 'invisible';
  // contactOfIds — владельцы профилей, у которых зритель сидит в контактах
  const canSeeLastSeen =
    u.id === viewerId || u.privacy_last_seen === 'everyone' || (u.privacy_last_seen === 'contacts' && contactOfIds.has(u.id));
  const showPresence = !deleted && (!invisible || u.id === viewerId) && canSeeLastSeen;
  return {
    id: u.id,
    username: u.username,
    displayName: deleted ? 'Удалённый аккаунт' : u.display_name,
    bio: deleted ? '' : u.bio,
    statusText: deleted ? '' : u.status_text,
    avatarUrl: !deleted && u.avatar_version ? `/api/users/${u.id}/avatar?v=${u.avatar_version}` : null,
    deleted,
    banned: u.status === 'banned',
    online: showPresence && !!hub?.isOnline(u.id) && u.presence_mode !== 'invisible',
    dnd: !deleted && u.presence_mode === 'dnd',
    lastSeen: showPresence ? u.last_seen_at || null : null,
    isContact: myContactIds.has(u.id),
    isBlocked: blockedIds.has(u.id),
    createdAt: u.created_at,
    self: u.id === viewerId,
  };
}

export const PUBLIC_COLS = `u.id, u.username, u.display_name, u.bio, u.status_text, u.avatar_version, u.presence_mode, u.status,
  u.privacy_last_seen, u.privacy_message, u.last_seen_at, u.created_at`;

/** Контекст зрителя: кого он добавил в контакты, кого заблокировал, у кого он в контактах. */
export async function viewerContext(db, viewerId, hub) {
  const mine = await db.all('SELECT contact_id AS id FROM contacts WHERE owner_id = ?', [viewerId]);
  const ofs = await db.all('SELECT owner_id AS id FROM contacts WHERE contact_id = ?', [viewerId]);
  const blk = await db.all('SELECT blocked_id AS id FROM blocks WHERE blocker_id = ?', [viewerId]);
  return {
    viewerId,
    hub,
    myContactIds: new Set(mine.map((r) => r.id)),
    contactOfIds: new Set(ofs.map((r) => r.id)),
    blockedIds: new Set(blk.map((r) => r.id)),
  };
}

export async function isBlockedEither(db, a, b) {
  const r = await db.get(
    'SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)',
    [a, b, b, a]
  );
  return !!r;
}

/** Можно ли писать пользователю: не заблокированы друг другом, аккаунт активен, учтена настройка «кто может писать». */
export async function assertCanMessage(db, fromId, toId) {
  const to = await db.get('SELECT id, status, privacy_message FROM users WHERE id = ?', [toId]);
  if (!to || to.status !== 'active') throw new HttpError(404, 'Пользователь недоступен.');
  if (await isBlockedEither(db, fromId, toId)) throw new HttpError(403, 'Нельзя написать этому пользователю.');
  if (to.privacy_message === 'contacts') {
    const c = await db.get('SELECT 1 AS x FROM contacts WHERE owner_id = ? AND contact_id = ?', [toId, fromId]);
    if (!c) throw new HttpError(403, 'Пользователь принимает сообщения только от своих контактов.');
  }
  return to;
}
