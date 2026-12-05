import crypto from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { HttpError, bad } from './util.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Защита от CSRF для изменяющих запросов:
 *  1) нужен заголовок X-Requested-With (чужой сайт не может отправить его без CORS-разрешения, а CORS мы не включаем);
 *  2) если браузер прислал Origin — он должен совпадать с адресом сайта.
 * Плюс cookie сессии имеет SameSite=Lax.
 */
export function csrfGuard(cfg) {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.get('x-requested-with') !== 'gamevault') {
      return next(new HttpError(403, 'Запрос отклонён (CSRF). Обновите страницу.'));
    }
    const origin = req.get('origin');
    if (origin) {
      let ok = false;
      try {
        const o = new URL(origin);
        const expectedHost = cfg.siteUrl ? new URL(cfg.siteUrl).host : req.get('host');
        ok = o.host === expectedHost || o.host === req.get('host');
      } catch { /* некорректный Origin */ }
      if (!ok) return next(new HttpError(403, 'Запрос отклонён: неизвестный источник.'));
    }
    next();
  };
}

/** Фабрика ограничителей частоты. Ответ — понятный JSON на русском. */
export function limiter({ windowMs, limit }, message = 'Слишком много запросов. Подождите немного и попробуйте снова.') {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: message }),
  });
}

// ---------- Токен формы («ловушка времени») ----------
// Сервер выдаёт подписанную метку времени при открытии формы. Человек не заполнит форму быстрее пары секунд,
// а у бота обычно либо нет токена, либо он отправляет форму мгновенно.
const sign = (cfg, payload) => crypto.createHmac('sha256', cfg.secret).update('ft:' + payload).digest('base64url');

export function issueFormToken(cfg) {
  const ts = String(Date.now());
  return `${ts}.${sign(cfg, ts)}`;
}

function verifyFormToken(cfg, token) {
  if (typeof token !== 'string' || token.length > 100) return false;
  const [ts, sig] = token.split('.');
  if (!ts || !sig || !/^\d{10,15}$/.test(ts)) return false;
  const expected = sign(cfg, ts);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  const age = Date.now() - Number(ts);
  return age >= cfg.bot.formTokenMinAgeMs && age <= cfg.bot.formTokenMaxAgeMs;
}

async function verifyTurnstile(cfg, token, ip) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const body = new URLSearchParams({ secret: cfg.turnstileSecret, response: token });
    if (ip) body.set('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
      signal: ctrl.signal,
    });
    const data = await r.json();
    return data.success === true;
  } catch (e) {
    console.error('[turnstile] не удалось проверить токен:', e.message);
    return false; // fail closed: если проверка недоступна — не пускаем
  } finally {
    clearTimeout(timer);
  }
}

const BOT_MESSAGE = 'Не удалось пройти проверку. Обновите страницу и попробуйте снова.';

/**
 * Проверка для форм регистрации/входа:
 *  - honeypot: скрытое поле «homepage_url» должно быть пустым;
 *  - токен формы (минимальное время заполнения);
 *  - Cloudflare Turnstile (если заданы ключи).
 * Все отказы возвращают одинаковое сообщение, чтобы боту было сложнее подбирать обход.
 */
export function botCheck(cfg, { requireToken = true } = {}) {
  return async (req, res, next) => {
    try {
      const b = req.body || {};
      if (typeof b.homepage_url === 'string' && b.homepage_url.trim() !== '') throw bad(BOT_MESSAGE);
      if (requireToken && !verifyFormToken(cfg, b.ft)) throw bad(BOT_MESSAGE);
      if (cfg.turnstileSecret && !(await verifyTurnstile(cfg, b.turnstile, req.ip))) throw bad(BOT_MESSAGE);
      next();
    } catch (e) {
      next(e);
    }
  };
}

// ---------- Блокировка подбора пароля ----------
// Ключ: "идентификатор + IP". 5 неудач подряд -> блокировка на 10 минут.
// Хранится в памяти процесса (для одного экземпляра сервера этого достаточно).
export function createLockout({ maxFails, lockMs }) {
  const map = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of map) if (v.until < now && v.last + lockMs < now) map.delete(k);
  }, 5 * 60_000);
  sweep.unref?.();
  return {
    check(key) {
      const e = map.get(key);
      if (e && e.until > Date.now()) return Math.ceil((e.until - Date.now()) / 60_000);
      return 0;
    },
    fail(key) {
      const e = map.get(key) || { count: 0, until: 0, last: 0 };
      e.count += 1;
      e.last = Date.now();
      if (e.count >= maxFails) {
        e.until = Date.now() + lockMs;
        e.count = 0;
      }
      map.set(key, e);
    },
    reset(key) {
      map.delete(key);
    },
  };
}
