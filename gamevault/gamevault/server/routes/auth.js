import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError, ah, bad, nowIso, uniqueSlug } from '../util.js';
import { isUniqueViolation } from '../db.js';
import * as v from '../validators.js';
import { botCheck, createLockout, issueFormToken, limiter } from '../security.js';
import { publicUser, requireAuth } from '../auth.js';

const BCRYPT_COST = 10;
// Фиктивный хеш: сравниваем с ним, когда пользователь не найден, чтобы время ответа не выдавало существование аккаунта
const DUMMY_HASH = bcrypt.hashSync('gamevault-timing-dummy', BCRYPT_COST);

async function loadUser(db, id) {
  return db.get(
    `SELECT u.id, u.username, u.email, u.role, u.status,
            p.id AS pub_id, p.outlet_name, p.slug AS pub_slug, p.status AS pub_status, p.reject_reason
     FROM users u LEFT JOIN publishers p ON p.user_id = u.id WHERE u.id = ?`,
    [id]
  );
}

export function authRoutes({ db, cfg, sessions }) {
  const r = Router();
  const lockout = createLockout(cfg.lockout);
  const registerLimit = limiter(cfg.limits.register, 'Слишком много регистраций с вашего адреса. Попробуйте позже.');
  const loginLimit = limiter(cfg.limits.login, 'Слишком много попыток входа. Попробуйте через несколько минут.');
  const bot = botCheck(cfg);

  r.get('/form-token', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ token: issueFormToken(cfg) });
  });

  r.get('/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ user: publicUser(req.user) });
  });

  // Единая функция создания пользователя (для игрока и для СМИ)
  async function createUser(body, role) {
    const name = v.username(body.username);
    const mail = v.email(body.email);
    const pass = v.password(body.password, { email: mail, username: name });
    const hash = await bcrypt.hash(pass, BCRYPT_COST);
    return { name, mail, hash, role };
  }

  async function ensureFree(name, mail) {
    const dupName = await db.get('SELECT id FROM users WHERE username_lc = ?', [name.toLowerCase()]);
    if (dupName) throw new HttpError(409, 'Это имя пользователя уже занято.', 'username');
    const dupMail = await db.get('SELECT id FROM users WHERE email = ?', [mail]);
    if (dupMail) throw new HttpError(409, 'Аккаунт с таким email уже существует.', 'email');
  }

  // --- Обычная регистрация ---
  r.post(
    '/register',
    registerLimit,
    bot,
    ah(async (req, res) => {
      const u = await createUser(req.body || {}, 'user');
      await ensureFree(u.name, u.mail);
      let row;
      try {
        row = await db.get(
          `INSERT INTO users (username, username_lc, email, password_hash, role, status, created_at, last_login_at)
           VALUES (?, ?, ?, ?, 'user', 'active', ?, ?) RETURNING id`,
          [u.name, u.name.toLowerCase(), u.mail, u.hash, nowIso(), nowIso()]
        );
      } catch (e) {
        if (isUniqueViolation(e)) throw new HttpError(409, 'Такое имя пользователя или email уже зарегистрированы.');
        throw e;
      }
      await sessions.create(res, row.id);
      res.status(201).json({ user: publicUser(await loadUser(db, row.id)) });
    })
  );

  // --- Регистрация от имени СМИ (аккаунт создаётся, но публиковать можно только после одобрения модератором) ---
  r.post(
    '/register-publisher',
    registerLimit,
    bot,
    ah(async (req, res) => {
      const body = req.body || {};
      const u = await createUser(body, 'publisher');
      const outlet = v.line(body.outletName, 'Название издания', { min: 2, max: 80, field: 'outletName' });
      const website = v.httpsUrl(body.website, 'Сайт издания', { field: 'website' });
      const about = v.text(body.description, 'О издании', { min: 20, max: 600, field: 'description' });
      if (body.agree !== true) throw bad('Подтвердите, что вы представляете это издание.', 'agree');
      await ensureFree(u.name, u.mail);
      const slug = await uniqueSlug(db, 'publishers', outlet);

      let userId;
      try {
        userId = await db.tx(async (t) => {
          const row = await t.get(
            `INSERT INTO users (username, username_lc, email, password_hash, role, status, created_at, last_login_at)
             VALUES (?, ?, ?, ?, 'publisher', 'active', ?, ?) RETURNING id`,
            [u.name, u.name.toLowerCase(), u.mail, u.hash, nowIso(), nowIso()]
          );
          await t.run(
            `INSERT INTO publishers (user_id, outlet_name, slug, website, description, status, created_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
            [row.id, outlet, slug, website, about, nowIso()]
          );
          return row.id;
        });
      } catch (e) {
        if (isUniqueViolation(e)) throw new HttpError(409, 'Такое имя пользователя, email или название издания уже зарегистрированы.');
        throw e;
      }
      await sessions.create(res, userId);
      res.status(201).json({ user: publicUser(await loadUser(db, userId)) });
    })
  );

  // --- Вход ---
  r.post(
    '/login',
    loginLimit,
    botCheck(cfg, { requireToken: false }),
    ah(async (req, res) => {
      const { login, password } = req.body || {};
      if (typeof login !== 'string' || typeof password !== 'string' || !login || !password || login.length > 254 || password.length > 200) {
        throw bad('Введите логин и пароль.');
      }
      const id = login.trim().toLowerCase();
      const key = `${id}|${req.ip}`;
      const wait = lockout.check(key);
      if (wait) throw new HttpError(429, `Слишком много неудачных попыток. Повторите через ${wait} мин.`);

      const user = await db.get('SELECT id, password_hash, status FROM users WHERE email = ? OR username_lc = ?', [id, id]);
      const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
      if (!user || !ok) {
        lockout.fail(key);
        throw new HttpError(401, 'Неверный логин или пароль.');
      }
      if (user.status !== 'active') throw new HttpError(403, 'Аккаунт заблокирован. Обратитесь к администрации.');
      lockout.reset(key);
      await db.run('UPDATE users SET last_login_at = ? WHERE id = ?', [nowIso(), user.id]);
      await sessions.create(res, user.id);
      res.json({ user: publicUser(await loadUser(db, user.id)) });
    })
  );

  r.post(
    '/logout',
    ah(async (req, res) => {
      await sessions.destroy(req, res);
      res.json({ ok: true });
    })
  );

  r.post(
    '/change-password',
    requireAuth,
    loginLimit,
    ah(async (req, res) => {
      const { currentPassword, newPassword } = req.body || {};
      if (typeof currentPassword !== 'string') throw bad('Введите текущий пароль.', 'currentPassword');
      const row = await db.get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
      if (!(await bcrypt.compare(currentPassword, row.password_hash))) {
        throw new HttpError(400, 'Текущий пароль указан неверно.', 'currentPassword');
      }
      const pass = v.password(newPassword, { email: req.user.email, username: req.user.username, field: 'newPassword' });
      const hash = await bcrypt.hash(pass, BCRYPT_COST);
      await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.user.id]);
      // Выходим со всех остальных устройств
      await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', [req.user.id, req.sessionHash]);
      res.json({ ok: true });
    })
  );

  r.get(
    '/my-reviews',
    requireAuth,
    ah(async (req, res) => {
      const items = await db.all(
        `SELECT r.id, r.rating, r.body, r.created_at, g.slug AS game_slug, g.title AS game_title
         FROM reviews r JOIN games g ON g.id = r.game_id
         WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 100`,
        [req.user.id]
      );
      res.json({
        items: items.map((x) => ({
          id: x.id, rating: x.rating, body: x.body, createdAt: x.created_at, gameSlug: x.game_slug, gameTitle: x.game_title,
        })),
      });
    })
  );

  return r;
}
