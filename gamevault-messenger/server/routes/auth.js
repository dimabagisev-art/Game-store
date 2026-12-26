import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError, ah, bad, nowIso } from '../util.js';
import { isUniqueViolation } from '../db.js';
import * as v from '../validators.js';
import { botCheck, createLockout, issueFormToken, issuePow, limiter, verifyPow } from '../security.js';
import crypto from 'node:crypto';
import { hashRecovery, newRecoveryCodes, newSecret, openSecret, otpauthUrl, sealSecret, verifyTotp } from '../totp.js';
import { hashToken, newToken, requireAuth, USER_COLS } from '../auth.js';
import { mailTemplates } from '../mailer.js';
import { selfShape } from '../users.js';
import { PERMS } from '../rbac.js';
import {createAppeals} from '../appeals.js';
import {isStaff} from '../rbac.js';
import {deviceTag,keysFor,linkedBan,rejectSignup,tag} from '../access.js';
import {numberOf,verifyPhone} from '../phone.js';
import { getSetting } from '../settings.js';
import { deleteAccount } from '../accounts.js';

const DAY = 24 * 3600_000;
export const LANGS = ['ru', 'uk', 'en'];

export async function loadSelf(db, id) {
  const u = await db.get(`SELECT ${USER_COLS} FROM users u WHERE u.id = ?`, [id]);
  if (!u) return null;
  const k = await db.get('SELECT key_id FROM user_keys WHERE user_id = ? AND is_current = 1', [id]);
  const out = selfShape(u, k?.key_id || null);
  // Права для интерфейса (сервер всё равно перепроверяет каждое действие)
  out.perms = u.role === 'owner' ? [...PERMS]
    : (await db.all('SELECT perm FROM role_permissions WHERE role = ?', [u.role])).map((x) => x.perm);
  const lim = await db.all(
    `SELECT id, kind, reason, expires_at FROM sanctions WHERE user_id = ? AND revoked_at IS NULL AND kind IN ('mute','spam')
     AND (expires_at IS NULL OR expires_at > ?)`, [id, nowIso()]);
  out.restrictions = lim.map((x) => ({ id: x.id, kind: x.kind, reason: x.reason, expiresAt: x.expires_at }));
  out.unreadNotices = Number((await db.get('SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND read_at IS NULL', [id])).n);
  return out;
}

export function authRoutes(ctx) {
  const { db, cfg, mailer, sessions, audit, hub, sanctions } = ctx;
  const r = Router();
  const lockout = createLockout(cfg.lockout);
  const registerLimit = limiter(cfg.limits.register, 'Слишком много регистраций с вашего адреса. Попробуйте позже.');
  const loginLimit = limiter(cfg.limits.login, 'Слишком много попыток входа. Попробуйте через несколько минут.');
  const mailLimit = limiter(cfg.limits.mail, 'Слишком много писем. Попробуйте позже.');
  const bot = botCheck(cfg);
  const botNoToken = botCheck(cfg, { requireToken: false });
  const baseUrl = (req) => cfg.siteUrl || `${req.protocol}://${req.get('host')}`;
  // Фиктивный хеш для выравнивания времени ответа, когда пользователь не найден
  const DUMMY_HASH = bcrypt.hashSync('gamevault-timing-dummy', cfg.bcryptCost);

  // ---------- Устройства ----------
  const deviceCookie = `${cfg.session.cookieName}d`;
  const deviceOpts = { httpOnly: true, secure: cfg.isProd, sameSite: 'lax', path: '/', maxAge: 400 * DAY };
  const devHash=deviceTag;
  const appeals=createAppeals(ctx);
  const signals=req=>keysFor(cfg,req.ip,req.cookies);
  let smsWindow=[];
  r.post('/phone-code',limiter({windowMs:3600000,limit:4}),bot,ah(async(req,res)=>{
    if(!cfg.phoneRequired) throw new HttpError(404,'Не найдено.');
    if(await linkedBan(db,signals(req))) rejectSignup();
    const phone=numberOf(req.body?.phone), hash=tag(cfg,'phone',phone),now=Date.now();
    smsWindow=smsWindow.filter(r=>now-r.at<3600000);
    const recent=smsWindow.filter(r=>r.hash===hash);
    if(smsWindow.length>=40 || recent.length>=3 || now-(recent.at(-1)?.at||0)<120000)
      throw new HttpError(429,'Слишком много запросов. Попробуйте позже.');
    smsWindow.push({hash,at:now});
    await verifyPhone(cfg,phone);
    res.json({ok:true});
  }));
  async function phoneFor(req){
    const phone=numberOf(req.body.phone);
    const verified=await verifyPhone(cfg,phone,req.body.sms||'');
    if(await linkedBan(db,{phone:verified})) rejectSignup();
    if(await db.get('SELECT id FROM users WHERE verified_phone_tag=?',[verified])) throw bad('Этот номер уже используется.');
    return verified;
  }
  const uaLabel = (ua) => {
    const s = String(ua || '');
    const br = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Browser';
    const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Mac OS/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
    return os ? `${br} · ${os}` : br;
  };

  /** Запоминает устройство; при входе с нового (если раньше были другие) создаёт уведомление и письмо. */
  async function trackDevice(req, res, userId) {
    let token = req.cookies?.[deviceCookie];
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) token = newToken();
    const h = devHash(token);
    const now = nowIso();
    const known = await db.get('SELECT 1 AS x FROM known_devices WHERE user_id = ? AND device_hash = ?', [userId, h]);
    const any = await db.get('SELECT COUNT(*) AS n FROM known_devices WHERE user_id = ?', [userId]);
    const label = uaLabel(req.get('user-agent'));
    if (known) await db.run('UPDATE known_devices SET last_seen_at = ? WHERE user_id = ? AND device_hash = ?', [now, userId, h]);
    else {
      await db.run('INSERT INTO known_devices (user_id, device_hash, label, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', [userId, h, label, now, now]);
      if (Number(any.n) > 0) {
        const ipMask = String(req.ip || '').replace(/(\d+\.\d+\.)\d+\.\d+/, '$1*.*');
        await sanctions.notice(userId, 'new_device', { label, ip: ipMask, at: now });
        await audit({ actor: userId, event: 'login_new_device', ip: req.ip });
        const u = await db.get('SELECT email, lang, email_verified_at FROM users WHERE id = ?', [userId]);
        if (cfg.mailEnabled && u?.email && u.email_verified_at) {
          mailer.send({ to: u.email, ...mailTemplates.newDevice(u.lang, { label, ip: ipMask, at: now }) }).catch(() => {});
        }
      }
    }
    res.cookie(deviceCookie, token, deviceOpts);
  }

  async function issueEmailToken(userId, kind, ttlMs) {
    const token = newToken();
    await db.run('DELETE FROM email_tokens WHERE user_id = ? AND kind = ?', [userId, kind]);
    await db.run('INSERT INTO email_tokens (user_id, kind, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)', [
      userId, kind, hashToken(token), new Date(Date.now() + ttlMs).toISOString(), nowIso(),
    ]);
    return token;
  }

  /** Находит и «сжигает» одноразовый токен. */
  async function consumeToken(token, kind) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw bad('Ссылка недействительна или устарела.');
    const row = await db.get('SELECT id, user_id, expires_at, used_at FROM email_tokens WHERE token_hash = ? AND kind = ?', [hashToken(token), kind]);
    if (!row || row.used_at || row.expires_at < nowIso()) throw bad('Ссылка недействительна или устарела.');
    const { changes } = await db.run('UPDATE email_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL', [nowIso(), row.id]);
    if (!changes) throw bad('Ссылка недействительна или устарела.');
    return row.user_id;
  }

  async function sendVerification(req, userId, to) {
    const token = await issueEmailToken(userId, 'verify', DAY);
    const link = `${baseUrl(req)}/verify-email?token=${token}`;
    const u = await db.get('SELECT lang FROM users WHERE id = ?', [userId]);
    await mailer.send({ to, ...mailTemplates.verify(u?.lang, link) });
  }

  r.get('/form-token', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ token: issueFormToken(cfg) });
  });

  r.get(
    '/me',
    ah(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!req.user) return res.json({ user: null });
      res.json({ user: await loadSelf(db, req.user.id) });
    })
  );

  // ---------- Регистрация ----------
  r.post(
    '/register',
    registerLimit,
    bot,
    ah(async (req, res) => {
      if ((await getSetting(db, 'registration_enabled')) !== '1') throw new HttpError(403, 'Регистрация временно закрыта администратором.');
      const b = req.body || {};
      if(await linkedBan(db,signals(req))) rejectSignup();
      const name = v.username(b.username);
      const display = v.displayName(b.displayName || b.username);
      const mail = v.email(b.email);
      const pass = v.password(b.password, { email: mail, username: name });
      const hash = await bcrypt.hash(pass, cfg.bcryptCost);
      const lang = LANGS.includes(b.lang) ? b.lang : 'ru';

      if (await db.get('SELECT id FROM users WHERE username_lc = ?', [name.toLowerCase()])) {
        throw new HttpError(409, 'Это имя пользователя уже занято.', 'username');
      }
      const exists = await db.get('SELECT id FROM users WHERE email = ?', [mail]);
      if (exists) {
        // Не раскрываем, что адрес уже зарегистрирован (если можем написать владельцу письмом)
        if (cfg.requireEmailVerification) {
          await mailer.send({ to: mail, ...mailTemplates.alreadyRegistered(LANGS.includes(b.lang) ? b.lang : 'ru') });
          return res.status(201).json({ needsVerification: true });
        }
        throw new HttpError(409, 'Аккаунт с таким email уже существует.', 'email');
      }

      const phone=cfg.phoneRequired?await phoneFor(req):null;
      let id;
      try {
        const row = await db.get(
          `INSERT INTO users (email, username, username_lc, display_name, password_hash, role, status, created_at, last_seen_at, lang, verified_phone_tag)
           VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?, ?, ?) RETURNING id`,
          [mail, name, name.toLowerCase(), display, hash, cfg.requireEmailVerification ? 'pending' : 'active', nowIso(), nowIso(), lang,phone]
        );
        id = row.id;
      } catch (e) {
        if (isUniqueViolation(e)) throw new HttpError(409, 'Такое имя пользователя или email уже зарегистрированы.');
        throw e;
      }
      await audit({ actor: id, event: 'register', ip: req.ip });
      if (cfg.requireEmailVerification) {
        await sendVerification(req, id, mail);
        return res.status(201).json({ needsVerification: true });
      }
      await sessions.create(req, res, id);
      await trackDevice(req, res, id);
      res.status(201).json({ user: await loadSelf(db, id) });
    })
  );

  r.post(
    '/verify-email',
    loginLimit,
    ah(async (req, res) => {
      const userId = await consumeToken(req.body?.token, 'verify');
      await db.run(`UPDATE users SET email_verified_at = ?, status = CASE WHEN status = 'pending' THEN 'active' ELSE status END WHERE id = ?`, [nowIso(), userId]);
      await audit({ actor: userId, event: 'email_verified', ip: req.ip });
      res.json({ ok: true });
    })
  );

  r.post(
    '/resend-verification',
    mailLimit,
    botNoToken,
    ah(async (req, res) => {
      const mail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (cfg.requireEmailVerification && mail) {
        const u = await db.get(`SELECT id FROM users WHERE email = ? AND status = 'pending'`, [mail]);
        if (u) await sendVerification(req, u.id, mail);
      }
      res.json({ ok: true }); // одинаковый ответ в любом случае
    })
  );

  // ---------- Вход / выход ----------
  r.post(
    '/login',
    loginLimit,
    botNoToken,
    ah(async (req, res) => {
      const { login, password } = req.body || {};
      if (typeof login !== 'string' || typeof password !== 'string' || !login || !password || login.length > 254 || password.length > 200) {
        throw bad('Введите логин и пароль.');
      }
      const id = login.trim().toLowerCase();
      const key = `${id}|${req.ip}`;
      const wait = lockout.check(key);
      if (wait) throw new HttpError(429, `Слишком много неудачных попыток. Повторите через ${wait} мин.`);

      // CAPTCHA при подозрительной активности: 3+ неудачи подряд. Turnstile (если настроен) уже проверен в botCheck,
      // иначе требуем proof-of-work.
      if (!cfg.turnstileSecret && lockout.streak(key) >= 3 && !verifyPow(cfg, req.body?.powChallenge, req.body?.powNonce)) {
        throw new HttpError(403, 'Слишком много неудачных попыток. Пройдите проверку.', undefined, 'captcha_required', { pow: issuePow(cfg) });
      }

      const user = await db.get(`SELECT id, role,verified_phone_tag,password_hash, status, totp_enabled, totp_secret, totp_last_step FROM users WHERE (email = ? OR username_lc = ?) AND status != 'deleted'`, [id, id]);
      const ok = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
      if (!user || !ok) {
        lockout.fail(key);
        await audit({ actor: user?.id ?? null, event: 'login_failed', ip: req.ip });
        throw new HttpError(401, 'Неверный логин или пароль.');
      }
      // Пароль верен: если хеш создан с меньшей «стоимостью», чем сейчас настроено, тихо обновляем его.
      try {
        if (bcrypt.getRounds(user.password_hash) < cfg.bcryptCost) {
          await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(password, cfg.bcryptCost), user.id]);
        }
      } catch { /* необязательное усиление: вход продолжается */ }
      if (user.status === 'pending') {
        const e = new HttpError(403, 'Подтвердите email: мы отправили вам письмо со ссылкой.');
        e.code = 'email_not_verified';
        throw e;
      }
      if (user.status !== 'active') throw new HttpError(403, 'Аккаунт заблокирован. Обратитесь к администрации.');
      const restriction=await appeals.restriction(req,user);
      const bind=cfg.phoneRequired && !restriction && !user.verified_phone_tag && !isStaff(user.role);
      if(bind && !req.body.sms) throw new HttpError(401,'Подтвердите номер телефона.',undefined,'phone_required');
      // Двухфакторная аутентификация: пароль верен, но без кода из приложения (или резервного кода) не пускаем
      if (user.totp_enabled) {
        const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
        if (!code) throw new HttpError(401, 'Введите код из приложения-аутентификатора.', 'code', 'totp_required');
        let passed = false;
        if (/^\d{6}$/.test(code)) {
          const step = verifyTotp(openSecret(cfg, user.totp_secret), code);
          if (step !== null && step > Number(user.totp_last_step)) {
            // шаг запоминаем: один и тот же код нельзя использовать дважды
            const { changes } = await db.run('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?', [step, user.id, step]);
            passed = changes > 0;
          }
        } else {
          const { changes } = await db.run('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', [nowIso(), user.id, hashRecovery(code)]);
          passed = changes > 0;
          if (passed) await audit({ actor: user.id, event: 'recovery_code_used', ip: req.ip });
        }
        if (!passed) {
          lockout.fail(key);
          await audit({ actor: user.id, event: 'login_2fa_failed', ip: req.ip });
          throw new HttpError(401, 'Неверный код подтверждения.', 'code', 'totp_required');
        }
      }
      lockout.reset(key);
      if(restriction) return appeals.blocked(req,user,restriction);
      if(bind){
        const verified=await phoneFor(req);
        const result=await db.run('UPDATE users SET verified_phone_tag=? WHERE id=? AND verified_phone_tag IS NULL',[verified,user.id]);
        if(!result.changes) throw bad('Повторите вход для отправки обращения.');
      }
      await db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', [nowIso(), user.id]);
      await sessions.create(req, res, user.id);
      await trackDevice(req, res, user.id);
      await audit({ actor: user.id, event: 'login_ok', ip: req.ip });
      res.json({ user: await loadSelf(db, user.id) });
    })
  );

  /** Обжалование блокировки аккаунта: войти нельзя, поэтому личность подтверждается логином и паролем. */
  r.post(
    '/appeal',limiter({windowMs:600000,limit:12}),
    (req,res,next)=>typeof req.body?.ticket==='string'?next():botNoToken(req,res,next),
    ah(async(req,res)=>{
      const text=v.text(req.body?.text,'Текст обращения',{min:10,max:1000,field:'text'});
      if(typeof req.body?.ticket==='string') return res.status(201).json(await appeals.submit(req,text));
      // Compatibility with earlier clients without 2FA.
      const {login,password}=req.body;
      if(typeof login!=='string'||!login||login.length>254||typeof password!=='string'||!password||password.length>200)
        throw bad('Введите логин и пароль.');
      const id=login.trim().toLowerCase(),key=id+'|'+req.ip;
      if(lockout.check(key)) throw new HttpError(429,'Слишком много запросов. Попробуйте позже.');
      const user=await db.get("SELECT id,role,verified_phone_tag,password_hash,totp_enabled FROM users WHERE (email=? OR username_lc=?) AND status='active'",[id,id]);
      const ok=await bcrypt.compare(password,user?.password_hash||DUMMY_HASH);
      if(!ok||!user||user.totp_enabled){lockout.fail(key);throw new HttpError(401,'Неверный логин или пароль.');}
      res.status(201).json(await appeals.submit(req,text,user));
    })
  );

  r.post(
    '/logout',
    ah(async (req, res) => {
      if (req.user) hub?.disconnectSession(req.sessionId);
      await sessions.destroy(req, res);
      res.json({ ok: true });
    })
  );

  r.post(
    '/logout-all',
    requireAuth,
    ah(async (req, res) => {
      await db.run('DELETE FROM sessions WHERE user_id = ?', [req.user.id]);
      hub?.disconnectUser(req.user.id);
      await audit({ actor: req.user.id, event: 'logout_all', ip: req.ip });
      await sessions.destroy(req, res);
      res.json({ ok: true });
    })
  );

  r.get(
    '/sessions',
    requireAuth,
    ah(async (req, res) => {
      const rows = await db.all('SELECT id, created_at, last_used_at, user_agent, ip FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_used_at DESC', [req.user.id, nowIso()]);
      const mask = (ip) => (ip ? String(ip).replace(/(\d+\.\d+\.)\d+\.\d+/, '$1*.*').replace(/([0-9a-f]*:[0-9a-f]*:).*/i, '$1…') : null);
      res.json({
        items: rows.map((s) => ({ id: s.id, createdAt: s.created_at, lastUsedAt: s.last_used_at, userAgent: s.user_agent, ip: mask(s.ip), current: s.id === req.sessionId })),
      });
    })
  );

  r.delete(
    '/sessions/:id',
    requireAuth,
    ah(async (req, res) => {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) throw new HttpError(404, 'Сеанс не найден.');
      const { changes } = await db.run('DELETE FROM sessions WHERE id = ? AND user_id = ?', [id, req.user.id]);
      if (!changes) throw new HttpError(404, 'Сеанс не найден.');
      hub?.disconnectSession(id);
      res.json({ ok: true });
    })
  );

  // ---------- Пароль ----------
  // Рассылка писем пока недоступна: сброс по e-mail отключён. Восстановление — по ключу (/auth/recover) или через поддержку.
  r.post(
    '/forgot',
    mailLimit,
    bot,
    ah(async (req, res) => {
      res.json({ ok: true, mailEnabled: false, message: 'Пока что у нас нет возможности рассылки писем. Восстановите доступ по ключу восстановления или обратитесь в поддержку.' });
    })
  );

  r.post(
    '/reset',
    loginLimit,
    ah(async (req, res) => {
      const userId = await consumeToken(req.body?.token, 'reset');
      const u = await db.get('SELECT email, username FROM users WHERE id = ?', [userId]);
      const pass = v.password(req.body?.password, { email: u.email || '', username: u.username });
      const hash = await bcrypt.hash(pass, cfg.bcryptCost);
      // Сброс по ссылке из письма доказывает владение почтой — подтверждаем её заодно
      await db.run(
        `UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?), status = CASE WHEN status = 'pending' THEN 'active' ELSE status END WHERE id = ?`,
        [hash, nowIso(), userId]
      );
      await db.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
      hub?.disconnectUser(userId);
      await audit({ actor: userId, event: 'password_reset_done', ip: req.ip });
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
      const row = await db.get('SELECT password_hash, email, username FROM users WHERE id = ?', [req.user.id]);
      if (!(await bcrypt.compare(currentPassword, row.password_hash))) throw new HttpError(400, 'Текущий пароль указан неверно.', 'currentPassword');
      const pass = v.password(newPassword, { email: row.email || '', username: row.username, field: 'newPassword' });
      await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(pass, cfg.bcryptCost), req.user.id]);
      const others = await db.all('SELECT id FROM sessions WHERE user_id = ? AND id != ?', [req.user.id, req.sessionId]);
      await db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', [req.user.id, req.sessionId]);
      for (const s of others) hub?.disconnectSession(s.id);
      await audit({ actor: req.user.id, event: 'password_changed', ip: req.ip });
      res.json({ ok: true });
    })
  );

  // ---------- Удаление аккаунта ----------
  r.post(
    '/delete-account',
    requireAuth,
    loginLimit,
    ah(async (req, res) => {
      const row = await db.get('SELECT password_hash, role FROM users WHERE id = ?', [req.user.id]);
      if (typeof req.body?.password !== 'string' || !(await bcrypt.compare(req.body.password, row.password_hash))) {
        throw new HttpError(400, 'Пароль указан неверно.', 'password');
      }
      if (row.role === 'owner') throw new HttpError(400, 'Владельца нельзя удалить.');
      hub?.disconnectUser(req.user.id);
      const affected = await deleteAccount(db, req.user.id);
      await audit({ actor: req.user.id, event: 'account_deleted', ip: req.ip });
      hub?.emit(affected, { t: 'refresh' });
      res.clearCookie(cfg.session.cookieName, { path: '/' });
      res.json({ ok: true });
    })
  );

  return r;
}
