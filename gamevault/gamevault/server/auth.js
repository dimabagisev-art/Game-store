import crypto from 'node:crypto';
import { HttpError, ah, nowIso } from './util.js';

export const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    role: u.role,
    publisher: u.pub_id
      ? { id: u.pub_id, outletName: u.outlet_name, slug: u.pub_slug, status: u.pub_status, rejectReason: u.reject_reason || null }
      : null,
  };
}

export function createSessions({ db, cfg }) {
  const { cookieName, ttlMs } = cfg.session;
  const cookieOpts = { httpOnly: true, secure: cfg.isProd, sameSite: 'lax', path: '/', maxAge: ttlMs };

  async function create(res, userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    await db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [
      hashToken(token),
      userId,
      new Date(now).toISOString(),
      new Date(now + ttlMs).toISOString(),
    ]);
    res.cookie(cookieName, token, cookieOpts);
  }

  async function destroy(req, res) {
    const token = req.cookies?.[cookieName];
    if (typeof token === 'string') await db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
    res.clearCookie(cookieName, { ...cookieOpts, maxAge: undefined });
  }

  /** Middleware: кладёт req.user (или null). Заблокированные пользователи сессию не получают. */
  const attach = ah(async (req, res, next) => {
    req.user = null;
    const token = req.cookies?.[cookieName];
    if (typeof token === 'string' && token.length > 20 && token.length < 100) {
      const u = await db.get(
        `SELECT u.id, u.username, u.email, u.role, u.status,
                p.id AS pub_id, p.outlet_name, p.slug AS pub_slug, p.status AS pub_status, p.reject_reason
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN publishers p ON p.user_id = u.id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
        [hashToken(token), nowIso()]
      );
      if (u && u.status === 'active') {
        req.user = u;
        req.sessionHash = hashToken(token);
      }
    }
    next();
  });

  async function cleanupExpired() {
    try {
      await db.run('DELETE FROM sessions WHERE expires_at < ?', [nowIso()]);
    } catch (e) {
      console.error('[sessions] очистка не удалась:', e.message);
    }
  }

  return { create, destroy, attach, cleanupExpired };
}

export const requireAuth = (req, res, next) =>
  req.user ? next() : next(new HttpError(401, 'Войдите в аккаунт, чтобы продолжить.'));

export const requireAdmin = (req, res, next) => {
  if (!req.user) return next(new HttpError(401, 'Войдите в аккаунт, чтобы продолжить.'));
  if (req.user.role !== 'admin') return next(new HttpError(403, 'Недостаточно прав.'));
  next();
};

/** Публиковать новости могут одобренные СМИ и администратор. */
export const requirePublisher = (req, res, next) => {
  if (!req.user) return next(new HttpError(401, 'Войдите в аккаунт, чтобы продолжить.'));
  if (req.user.role === 'admin') return next();
  if (req.user.role !== 'publisher') return next(new HttpError(403, 'Доступно только аккаунтам СМИ.'));
  if (req.user.pub_status !== 'approved') {
    return next(new HttpError(403, 'Аккаунт СМИ ещё не подтверждён модератором — публикация пока недоступна.'));
  }
  next();
};
