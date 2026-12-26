import { keysFor,linkedBan } from './access.js';
import crypto from 'node:crypto';
import { HttpError, ah, nowIso } from './util.js';

export const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');

const USER_COLS = `u.id, u.email, u.username, u.display_name, u.role, u.status, u.email_verified_at, u.bio, u.status_text,
  u.avatar_version, u.presence_mode, u.privacy_last_seen, u.privacy_message, u.privacy_receipts, u.created_at,
  u.lang, u.hidden_from_search, u.privacy_profile, u.ghost_mode, u.status_emoji, u.totp_enabled, u.cover_json,
  (SELECT v.kind FROM verifications v WHERE v.user_id = u.id) AS vkind`;

export function createSessions({ db, cfg }) {
  const { cookieName, ttlMs } = cfg.session;
  const cookieOpts = { httpOnly: true, secure: cfg.isProd, sameSite: 'lax', path: '/', maxAge: ttlMs };

  async function create(req, res, userId, deviceHash) {
    const token = newToken();
    const now = Date.now();
    await db.run(
      'INSERT INTO sessions (token_hash, user_id, created_at, last_used_at, expires_at, user_agent, ip, device_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [hashToken(token), userId, new Date(now).toISOString(), new Date(now).toISOString(), new Date(now + ttlMs).toISOString(),
        String(req.get('user-agent') || '').slice(0, 200), req.ip || null, deviceHash]
    );
    res.cookie(cookieName, token, cookieOpts);
  }

  async function destroy(req, res) {
    const token = req.cookies?.[cookieName];
    if (typeof token === 'string') await db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
    res.clearCookie(cookieName, { ...cookieOpts, maxAge: undefined });
  }

  /** Находит пользователя по cookie (для HTTP и для WebSocket). */
  async function userFromToken(token,keys) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const row = await db.get(
      `SELECT ${USER_COLS}, u.verified_phone_tag, s.device_hash AS session_device, s.id AS session_id, s.last_used_at AS session_used
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      [hashToken(token), nowIso()]
    );
    if (!row || row.status !== 'active') return null;
    // Бан действует независимо от сессии: даже если токен остался, пустить нельзя (обход повторным входом исключён).
    const now = nowIso();
    const lim = await db.all(
      `SELECT kind, reason, expires_at FROM sanctions
       WHERE user_id = ? AND revoked_at IS NULL AND kind IN ('ban','mute','spam') AND (expires_at IS NULL OR expires_at > ?)`,
      [row.id, now]
    );
    if (lim.some((x) => x.kind === 'ban')) {
      await db.run('DELETE FROM sessions WHERE user_id = ?', [row.id]);
      return null;
    }
    if(keys && row.session_device) keys.sessionDevice=row.session_device;
    delete row.session_device;
    if(keys && await linkedBan(db,keys,row)) return null;
    delete row.verified_phone_tag;
    row.mute = lim.find((x) => x.kind === 'mute') || null;
    row.spamBlock = lim.find((x) => x.kind === 'spam') || null;
    // обновляем «последнее использование» не чаще раза в 5 минут
    if (Date.now() - Date.parse(row.session_used) > 5 * 60_000) {
      await db.run('UPDATE sessions SET last_used_at = ? WHERE id = ?', [nowIso(), row.session_id]);
    }
    return row;
  }

  const attach = ah(async (req, res, next) => {
    req.user = null;
    const u = await userFromToken(req.cookies?.[cookieName],keysFor(cfg,req.ip,req.cookies));
    if (u) {
      req.user = u;
      req.sessionId = u.session_id;
    }
    next();
  });

  async function cleanupExpired() {
    try {
      await db.run('DELETE FROM sessions WHERE expires_at < ?', [nowIso()]);
      await db.run('DELETE FROM email_tokens WHERE expires_at < ?', [nowIso()]);
    } catch (e) {
      console.error('[sessions] очистка не удалась:', e.message);
    }
  }

  return { create, destroy, attach, userFromToken, cleanupExpired, cookieName };
}

export const requireAuth = (req, res, next) =>
  req.user ? next() : next(new HttpError(401, 'Войдите в аккаунт, чтобы продолжить.'));

export { USER_COLS };
