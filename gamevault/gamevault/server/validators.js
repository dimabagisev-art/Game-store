import { STORES } from './schema.js';
import { bad } from './util.js';

// Невидимые символы и «управляющие» символы, которыми подделывают имена и прячут спам
const INVISIBLE = /[​-‏‪-‮⁠-⁯﻿]/g;
const CONTROL_LINE = /[\u0000-\u001f\u007f]/g;
const CONTROL_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Однострочный текст. */
export function line(v, label, { min = 0, max = 200, required = true, field } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`Поле «${label}» обязательно.`, field);
    return '';
  }
  if (typeof v !== 'string') throw bad(`Поле «${label}» заполнено неверно.`, field);
  const s = v.normalize('NFC').replace(INVISIBLE, '').replace(CONTROL_LINE, ' ').replace(/\s+/g, ' ').trim();
  if (!s && required) throw bad(`Поле «${label}» обязательно.`, field);
  if (s.length < min) throw bad(`«${label}»: минимум ${min} симв.`, field);
  if (s.length > max) throw bad(`«${label}»: максимум ${max} симв.`, field);
  return s;
}

/** Многострочный текст (сохраняем переводы строк). */
export function text(v, label, { min = 0, max = 5000, required = true, field } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`Поле «${label}» обязательно.`, field);
    return '';
  }
  if (typeof v !== 'string') throw bad(`Поле «${label}» заполнено неверно.`, field);
  const s = v
    .normalize('NFC')
    .replace(INVISIBLE, '')
    .replace(CONTROL_TEXT, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!s && required) throw bad(`Поле «${label}» обязательно.`, field);
  if (s.length < min) throw bad(`«${label}»: минимум ${min} симв.`, field);
  if (s.length > max) throw bad(`«${label}»: максимум ${max} симв.`, field);
  return s;
}

export function int(v, label, { min, max, field } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`«${label}»: число от ${min} до ${max}.`, field);
  return n;
}

export function oneOf(v, label, allowed, { field } = {}) {
  if (!allowed.includes(v)) throw bad(`«${label}»: недопустимое значение.`, field);
  return v;
}

const isIpHost = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[');

/** Только https, без логина/пароля, без IP-адресов и localhost. */
export function httpsUrl(v, label, { required = true, field, allowLocalArt = false } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`Поле «${label}» обязательно.`, field);
    return null;
  }
  if (typeof v !== 'string' || v.length > 600) throw bad(`«${label}»: некорректная ссылка.`, field);
  const raw = v.trim();
  if (allowLocalArt && /^\/art\/[a-z0-9\-/]+\.svg$/.test(raw)) return raw;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw bad(`«${label}»: введите полную ссылку, начинающуюся с https://`, field);
  }
  if (u.protocol !== 'https:') throw bad(`«${label}»: допускаются только ссылки https://`, field);
  if (u.username || u.password) throw bad(`«${label}»: ссылка не должна содержать логин или пароль.`, field);
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || isIpHost(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw bad(`«${label}»: недопустимый адрес сайта.`, field);
  }
  return u.toString();
}

export function hostAllowed(host, patterns) {
  return patterns.some((p) => (p === '*' ? true : p.startsWith('*.') ? host.endsWith(p.slice(1)) : host === p));
}

/** Ссылка на магазин: домен должен соответствовать выбранному магазину. */
export function storeLink(store, url, label = 'Ссылка на магазин') {
  const def = STORES[store];
  if (!def) throw bad('Неизвестный магазин.', 'links');
  const clean = httpsUrl(url, label, { field: 'links' });
  const host = new URL(clean).hostname.toLowerCase();
  if (!hostAllowed(host, def.hosts)) {
    throw bad(`Ссылка «${def.label}» должна вести на ${def.hosts.filter((h) => h !== '*').join(' или ')}.`, 'links');
  }
  return clean;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const DISPOSABLE = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', '10minutemail.com', 'tempmail.com', 'temp-mail.org',
  'trashmail.com', 'yopmail.com', 'sharklasers.com', 'getnada.com', 'throwawaymail.com', 'maildrop.cc',
  'dispostable.com', 'fakeinbox.com', 'mintemail.com', 'tempail.com', 'emailondeck.com', 'mohmal.com',
]);

export function email(v, { field = 'email' } = {}) {
  const s = line(v, 'Email', { max: 254, field }).toLowerCase();
  if (!EMAIL_RE.test(s)) throw bad('Введите корректный email.', field);
  const domain = s.split('@')[1];
  if (DISPOSABLE.has(domain)) throw bad('Одноразовые адреса электронной почты не принимаются.', field);
  return s;
}

const RESERVED_NAMES = new Set([
  'admin', 'administrator', 'moderator', 'mod', 'support', 'staff', 'root', 'system', 'gamevault', 'official',
  'team', 'news', 'editor', 'redaktsiya', 'help', 'info', 'null', 'undefined',
]);

/** Только латиница, цифры, _ и - (кириллица запрещена, чтобы нельзя было подделать ник символами-двойниками). */
export function username(v, { field = 'username' } = {}) {
  const s = line(v, 'Имя пользователя', { min: 3, max: 24, field });
  if (!/^[A-Za-z0-9_-]+$/.test(s)) {
    throw bad('Имя пользователя: только латинские буквы, цифры, «_» и «-».', field);
  }
  if (RESERVED_NAMES.has(s.toLowerCase())) throw bad('Это имя зарезервировано, выберите другое.', field);
  return s;
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123',
  'qwertyuiop', '11111111', '00000000', 'iloveyou', 'admin123', 'letmein1', 'welcome1', 'gamevault', 'qazwsxedc',
  'zaq12wsx', '1q2w3e4r', 'passw0rd', 'abc12345', 'йцукенгшщ', 'пароль123', '987654321',
]);

export function password(v, { email: mail = '', username: name = '', field = 'password' } = {}) {
  if (typeof v !== 'string') throw bad('Введите пароль.', field);
  if (v.length < 8) throw bad('Пароль: минимум 8 символов.', field);
  if (Buffer.byteLength(v, 'utf8') > 72) throw bad('Пароль слишком длинный (максимум 72 байта).', field);
  const lower = v.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) throw bad('Слишком простой пароль, придумайте другой.', field);
  if (/^(.)\1+$/.test(v)) throw bad('Пароль не должен состоять из одного повторяющегося символа.', field);
  if (name && lower.includes(name.toLowerCase()) && name.length >= 4) throw bad('Пароль не должен содержать имя пользователя.', field);
  if (mail && lower === mail.toLowerCase()) throw bad('Пароль не должен совпадать с email.', field);
  if (!/[^\d]/.test(v)) throw bad('Пароль не должен состоять только из цифр.', field);
  return v;
}

// В отзывах запрещаем ссылки — это главный канал спама
const LINK_RE = /(https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|ru|ua|net|org|io|me|xyz|top|ly|cc|co|info|biz|shop|site|online|club|pw|tk|gg|tv)\b|t\.me\/|@[a-z0-9_]{4,}\b)/i;
export const containsLink = (s) => LINK_RE.test(s);

export function isValidDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
