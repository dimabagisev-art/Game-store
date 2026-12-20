// Мелкие помощники для DOM. Весь пользовательский текст вставляется ТОЛЬКО через textContent / createTextNode — без innerHTML.
import { t, getLang, getLocale } from './i18n.js';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && k !== 'list' && k !== 'form' && typeof v !== 'object') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

// ---------- Иконки (статичные SVG, строятся через DOM) ----------
const ICONS = {
  layers: 'M12 3L2 8L12 13L22 8ZM2 12L12 17L22 12M2 16L12 21L22 16',
  anchor: 'M12 8a3 3 0 1 0 0-6a3 3 0 1 0 0 6V22M7 11H17M2 14Q3 21 12 22Q21 21 22 14M2 14L6 16M22 14L18 16',
  games: 'M8 6h8q4 0 5 6l1 5c0 3-3 4-5 2l-3-3h-4l-3 3c-2 2-5 1-5-2l1-5q1-6 5-6zM6 11h4M8 9v4M15 12h.2M18 10h.2',
  flip: 'M4 4v5h5M20 20v-5h-5M5.5 15a7.5 7.5 0 0 0 13 2.5M18.5 9A7.5 7.5 0 0 0 5.5 6.5',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3',
  menu: 'M4 6h16M4 12h16M4 18h16',
  back: 'M15 5l-7 7 7 7',
  send: 'M4 12l16-8-6 17-3-7-7-2z',
  clip: 'M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z',
  video: 'M3 7h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H3zM16 11l5-3v8l-5-3',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  micoff: 'M3 3l18 18M9 9v3a3 3 0 0 0 5 2M15 10V6a3 3 0 0 0-5.5-1.7M5 11a7 7 0 0 0 11 5.7M12 18v3',
  camoff: 'M3 3l18 18M9 7h5a2 2 0 0 1 2 2v3M16 15v0a2 2 0 0 1-2 2H4a1 1 0 0 1-1-1V8M16 11l5-3v8',
  screen: 'M3 5h18v11H3zM8 21h8M12 16v5',
  hangup: 'M3 12c5-4 13-4 18 0l-3 3-3-2v-2a10 10 0 0 0-6 0v2l-3 2z',
  x: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  check2: 'M2 13l4 4 8-10M10 17l1 .8L21 8',
  plus: 'M12 5v14M5 12h14',
  more: 'M12 5v.01M12 12v.01M12 19v.01',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v8',
  reply: 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 5 5v1',
  fwd: 'M15 7l5 5-5 5M20 12H9a5 5 0 0 0-5 5v1',
  edit: 'M4 20h4l11-11-4-4L4 16zM13 7l4 4',
  trash: 'M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12l2-1-1-3-2 .5a7 7 0 0 0-1.5-1L16 5l-3-1-1 2h-1L10 4 7 5l-.5 2.5A7 7 0 0 0 5 8.5L3 8 2 11l2 1v1l-2 1 1 3 2-.5a7 7 0 0 0 1.5 1L8 19l3 1 1-2h1l1 2 3-1 .5-2.5a7 7 0 0 0 1.5-1l2 .5 1-3-2-1z',
  users: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20a6 6 0 0 1 12 0M16 11a3 3 0 1 0 0-5M18 14a5 5 0 0 1 3 5',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  down: 'M6 9l6 6 6-6',
  file: 'M7 3h7l5 5v13H7zM14 3v5h5',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  bookmark: 'M7 4h10v16l-5-4-5 4z',
  archive: 'M4 5h16v4H4zM6 9v10h12V9M10 13h4',
  megaphone: 'M4 10v4l12 5V5zM16 9a3 3 0 0 1 0 6M7 15v4h3',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  folder: 'M3 6h6l2 2h10v11H3z',
  poll: 'M5 20V10M12 20V4M19 20v-7',
  palette: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2s0-2 1.5-2h2a3 3 0 0 0 3-3 9 9 0 0 0-8-11z',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  bellOff: 'M3 3l18 18M6 16V11c0-1 .3-2 .8-2.8M9 5.5A6 6 0 0 1 18 11v5l2 2H8',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h3v3h-3zM19 14v6M14 19h2',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5',
  moon: 'M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  block: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 6l12 12',
  gift: 'M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8C10 3 6 4 7 7c.5 1.5 3 1 5 1zM12 8c2-5 6-4 5-1-.5 1.5-3 1-5 1z',
  wallet: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l2-3h12l1 3M16 13.5h2',
  coin: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v10M9.5 10c0-1.2 1-1.8 2.5-1.8s2.5.6 2.5 1.8-1 1.4-2.5 1.7-2.5.6-2.5 1.8 1 1.8 2.5 1.8 2.5-.6 2.5-1.8',
  smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 14a5 5 0 0 0 8 0M9 9v.01M15 9v.01',
};
export function icon(name, cls = 'ico') {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name] || ''); s.append(p);
  return s;
}
export const iconBtn = (name, label, onclick, extra = '') =>
  h('button', { class: `icon-btn ${extra}`, type: 'button', title: label, 'aria-label': label, onclick }, icon(name));

// ---------- Аватары ----------
const COLORS = ['#e17076', '#7bc862', '#e5ca77', '#65aadd', '#a695e7', '#ee7aae', '#6ec9cb', '#faa774'];
export function avatar(entity, { size = '', online = false, dnd = false } = {}) {
  const name = entity?.displayName || entity?.title || entity?.username || '?';
  const el = h('div', { class: `av ${size}`, style: entity?.avatarUrl ? '' : `background:${COLORS[Math.abs(hash(String(entity?.id ?? name))) % COLORS.length]}` });
  if (entity?.avatarUrl) el.append(h('img', { src: entity.avatarUrl, alt: '', loading: 'lazy' }));
  else el.append((name.trim()[0] || '?').toUpperCase());
  if (online) el.append(h('span', { class: `dot ${dnd ? 'dnd' : ''}` }));
  return el;
}
function hash(s) { let x = 0; for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0; return x; }

// ---------- Время ----------
const loc = () => getLocale();
export const fmtClock = (iso) => new Date(iso).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
export function fmtListTime(iso) {
  if (!iso) return '';
  const d = new Date(iso), n = new Date();
  if (d.toDateString() === n.toDateString()) return fmtClock(iso);
  if (n - d < 6 * 864e5) return d.toLocaleDateString(loc(), { weekday: 'short' });
  return d.toLocaleDateString(loc(), { day: '2-digit', month: '2-digit', year: '2-digit' });
}
export function fmtDay(iso) {
  const d = new Date(iso), n = new Date(), y = new Date(n - 864e5);
  if (d.toDateString() === n.toDateString()) return t('Сегодня');
  if (d.toDateString() === y.toDateString()) return t('Вчера');
  return d.toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' });
}
export function fmtLastSeen(iso) {
  if (!iso) return t('был(а) давно');
  const d = new Date(iso), mins = Math.floor((Date.now() - d) / 60000);
  if (mins < 1) return t('был(а) только что');
  if (mins < 60) return t('был(а) {n} мин. назад', { n: mins });
  const same = d.toDateString() === new Date().toDateString();
  return same ? t('был(а) в {time}', { time: fmtClock(iso) }) : t('был(а) {date}', { date: d.toLocaleDateString(loc(), { day: 'numeric', month: 'short' }) });
}
export function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
export const fmtDuration = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// ---------- Уведомления внутри страницы, меню, модальные окна ----------
export function toast(text, { error = false, ms = 3500 } = {}) {
  const box = document.getElementById('toasts');
  const el = h('div', { class: `toast ${error ? 'err' : ''}`, role: error ? 'alert' : 'status', text });
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; document.removeEventListener('pointerdown', outside, true); }
function outside(e) { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }
/** items: [{ label, icon, onClick, danger }] | 'hr' | { emoji: [...], onPick } */
export function showMenu(x, y, items) {
  closeMenu();
  const m = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it === 'hr') m.append(h('hr'));
    else if (it.emoji) m.append(h('div', { class: 'emoji-row' }, it.emoji.map((e) => h('button', { type: 'button', onclick: () => { closeMenu(); it.onPick(e); } }, e))));
    else m.append(h('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : '', onclick: () => { closeMenu(); it.onClick(); } }, it.icon ? icon(it.icon) : null, it.label));
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  openMenu = m;
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  m.querySelector('button')?.focus();
}

/** Модальное окно. Возвращает { close, body, el }. */
export function modal({ title, body, actions = [], wide = false, onClose }) {
  const prevFocus = document.activeElement;
  const bodyEl = h('div', { class: 'modal-b' }, body);
  const box = h('div', { class: `modal ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const ov = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === ov) close(); } }, box);
  function close() { ov.remove(); document.removeEventListener('keydown', key); prevFocus?.focus?.(); onClose?.(); }
  const key = (e) => { if (e.key === 'Escape' && [...document.querySelectorAll('.overlay')].pop() === ov) { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', key);
  box.append(h('div', { class: 'modal-h' }, h('h2', { text: title }), iconBtn('x', t('Закрыть'), close)), bodyEl);
  if (actions.length) {
    box.append(h('div', { class: 'modal-f' }, actions.map((a) => h('button', { type: 'button', class: `btn ${a.kind || ''}`, onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true;
      try { const keep = await a.onClick?.(close, bodyEl); if (keep !== false && !a.stay) close(); } finally { b.disabled = false; }
    } }, a.label))));
  }
  document.body.append(ov);
  (ov.querySelector('input, textarea, select') || ov.querySelector('.btn'))?.focus();
  return { close, body: bodyEl, el: box };
}
export function confirmBox(title, text, { ok = t('Подтвердить'), danger = false } = {}) {
  return new Promise((res) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; res(v); } };
    modal({ title, body: h('p', { text }), onClose: () => finish(false), actions: [
      { label: t('Отмена'), kind: 'sec', onClick: () => finish(false) },
      { label: ok, kind: danger ? 'danger' : '', onClick: () => finish(true) },
    ] });
  });
}

/**
 * Повторное подтверждение личности для критических операций администратора: просит пароль (и, если нужно, причину).
 * Возвращает { password, reason } или null, если окно закрыли. Пароль никуда не сохраняется.
 */
export function reauthBox(title, text, { reason = false, ok = t('Подтвердить'), danger = false } = {}) {
  return new Promise((res) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; res(v); } };
    const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: t('Ваш пароль'), 'aria-label': t('Ваш пароль') });
    const why = reason ? h('input', { type: 'text', maxlength: '300', placeholder: t('Причина (обязательно)'), 'aria-label': t('Причина') }) : null;
    modal({ title, body: h('div', { class: 'stack' }, h('p', { text }), h('p', { class: 'hint', text: t('Это критическая операция: подтвердите, что это вы.') }), pw, why), onClose: () => finish(null), actions: [
      { label: t('Отмена'), kind: 'sec', onClick: () => finish(null) },
      { label: ok, kind: danger ? 'danger' : '', onClick: () => {
        if (!pw.value) { toast(t('Введите пароль.'), { error: true }); return false; }
        if (why && why.value.trim().length < 3) { toast(t('Укажите причину.'), { error: true }); return false; }
        finish({ password: pw.value, reason: why ? why.value.trim() : undefined });
      } },
    ] });
  });
}

/** Вставляет текст с кликабельными http(s)-ссылками. Ссылки собираются через DOM, поэтому XSS невозможен. */
export function linkify(text) {
  const out = [];
  const re = /\bhttps?:\/\/[^\s<>"']+/gi;
  let last = 0, m;
  while ((m = re.exec(text))) {
    let url = m[0].replace(/[.,;:!?)\]]+$/, '');
    if (m.index > last) out.push(text.slice(last, m.index));
    try {
      const u = new URL(url);
      out.push(h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer nofollow' }, url));
    } catch { out.push(url); }
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Лёгкое форматирование текста сообщений: `код`, ```блок```, **жирный**, _курсив_, ~~зачёркнутый~~, ||спойлер||. Только через DOM (без innerHTML). */
export function richText(text) {
  const out = [];
  const re = /```([\s\S]+?)```|`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\|\|([^|\n]+)\|\||(?<![\w])_([^_\n]+)_(?![\w])/g;
  let last = 0, m;
  const plain = (str) => { if (str) out.push(...linkify(str)); };
  while ((m = re.exec(text))) {
    plain(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(h('pre', { class: 'fmt-pre' }, h('code', { text: m[1].replace(/^\n/, '') })));
    else if (m[2] !== undefined) out.push(h('code', { class: 'fmt-code', text: m[2] }));
    else if (m[3] !== undefined) out.push(h('b', null, ...linkify(m[3])));
    else if (m[4] !== undefined) out.push(h('s', null, ...linkify(m[4])));
    else if (m[5] !== undefined) { const sp = h('span', { class: 'fmt-spoiler', title: 'Нажмите, чтобы показать' }, ...linkify(m[5])); sp.addEventListener('click', () => sp.classList.toggle('open')); out.push(sp); }
    else out.push(h('i', null, ...linkify(m[6])));
    last = m.index + m[0].length;
  }
  plain(text.slice(last));
  return out;
}

export function debounce(fn, ms) { let id; return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function fileToBytes(file) { return file.arrayBuffer().then((b) => new Uint8Array(b)); }

// Безопасный append: null/undefined/false не превращаются в текст "null" (баг «nullnullnull»)
(() => {
  for (const P of [Element.prototype, DocumentFragment.prototype]) {
    const orig = P.append;
    P.append = function (...nodes) { return orig.apply(this, nodes.filter((n) => n !== null && n !== undefined && n !== false)); };
  }
})();
