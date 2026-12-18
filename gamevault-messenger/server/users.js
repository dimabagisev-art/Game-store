import { HttpError } from './util.js';

export function parseCover(j) { try { return j ? JSON.parse(j) : null; } catch { return null; } }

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
    lang: u.lang || 'ru',
    statusEmoji: u.status_emoji || '',
    hiddenFromSearch: !!u.hidden_from_search,
    privacy: {
      lastSeen: u.privacy_last_seen, message: u.privacy_message, receipts: !!u.privacy_receipts, profile: u.privacy_profile || 'everyone',
    },
    ghostMode: !!u.ghost_mode,
    totpEnabled: !!u.totp_enabled,
    cover: parseCover(u.cover_json),
    verified: u.vkind || null,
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
  // Приватность профиля: био и статус видны всем / только контактам / никому
  const pp = u.privacy_profile || 'everyone';
  const canSeeProfile = !deleted && (u.id === viewerId || pp === 'everyone' || (pp === 'contacts' && contactOfIds.has(u.id)));
  return {
    id: u.id,
    username: u.username,
    displayName: deleted ? 'Удалённый аккаунт' : u.display_name,
    bio: canSeeProfile ? u.bio : '',
    statusText: canSeeProfile ? u.status_text : '',
    statusEmoji: canSeeProfile ? u.status_emoji || '' : '',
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
    verified: deleted ? null : u.vkind || null,
    cover: deleted || !canSeeProfile ? null : parseCover(u.cover_json),
  };
}

export const PUBLIC_COLS = `u.id, u.username, u.display_name, u.bio, u.status_text, u.avatar_version, u.presence_mode, u.status,
  u.privacy_last_seen, u.privacy_message, u.last_seen_at, u.created_at, u.status_emoji, u.privacy_profile, u.hidden_from_search, u.role, u.cover_json,
  (SELECT v.kind FROM verifications v WHERE v.user_id = u.id) AS vkind`;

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

/**
 * Антимошенничество: аккаунты, на которые за 30 дней пожаловались ≥3 РАЗНЫХ пользователей (спам/мошенничество/оскорбления)
 * и жалобы не отклонены, помечаются предупреждением. Это сигнал, а не приговор — решение принимает модерация.
 * Возвращает Map(userId -> true).
 */
export async function scamFlags(db, ids, threshold = 3) {
  const out = new Map();
  if (!ids.length) return out;
  const rows = await db.all(
    `SELECT reported_id, COUNT(DISTINCT reporter_id) AS n FROM reports
      WHERE category IN ('spam', 'fraud', 'abuse') AND status != 'dismissed' AND created_at > ?
        AND reported_id IN (${ids.map(() => '?').join(',')}) GROUP BY reported_id`,
    [new Date(Date.now() - 30 * 86400_000).toISOString(), ...ids]
  );
  for (const r of rows) if (Number(r.n) >= threshold) out.set(r.reported_id, true);
  return out;
}
