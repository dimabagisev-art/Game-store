// Оригинальное оформление NFT GameVault, знаки верификации и фон профиля.
// Картинка NFT строится прямо в браузере из атрибутов (модель, символ, фон, паттерн, редкость) — внешних файлов не нужно.
// Если у коллекции есть загруженная картинка, она ложится поверх фона и паттерна конкретного экземпляра.
import { h } from './ui.js';
import { t } from './i18n.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of kids.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};

export const RARITY = {
  common: { label: () => t('Обычный'), color: '#94a3b8' },
  uncommon: { label: () => t('Необычный'), color: '#4ade80' },
  rare: { label: () => t('Редкий'), color: '#38bdf8' },
  epic: { label: () => t('Эпический'), color: '#c084fc' },
  legendary: { label: () => t('Легендарный'), color: '#fbbf24' },
  mythic: { label: () => t('Мифический'), color: '#fb7185' },
};
export const rarityLabel = (r) => (RARITY[r] || RARITY.common).label();
export const rarityChip = (r) => h('span', { class: `rchip r-${r}`, text: rarityLabel(r) });

// Формы «моделей». Рисуются в рамке 100×100 вокруг центра.
const MODEL_PATHS = {
  Orb: (g) => [s('circle', { cx: 50, cy: 50, r: 26, fill: g }), s('ellipse', { cx: 42, cy: 40, rx: 9, ry: 6, fill: '#fff', opacity: '.35' })],
  Crystal: (g) => [s('path', { d: 'M50 20 74 44 50 82 26 44z', fill: g }), s('path', { d: 'M50 20 62 44 50 82 38 44z', fill: '#fff', opacity: '.22' })],
  Star: (g) => [s('path', { d: 'm50 20 8 20 22 2-17 14 6 22-19-12-19 12 6-22-17-14 22-2z', fill: g })],
  Hex: (g) => [s('path', { d: 'M50 22 74 36v28L50 78 26 64V36z', fill: g }), s('path', { d: 'M50 34 64 42v16L50 66 36 58V42z', fill: '#fff', opacity: '.22' })],
  Ring: (g) => [s('circle', { cx: 50, cy: 50, r: 25, fill: 'none', stroke: g, 'stroke-width': 11 })],
  Wave: (g) => [s('path', { d: 'M20 56c10-18 20-18 30 0s20 18 30 0v14c-10 18-20 18-30 0s-20-18-30 0z', fill: g })],
  Leaf: (g) => [s('path', { d: 'M28 72C26 44 44 26 74 26c2 30-14 48-42 48z', fill: g }), s('path', { d: 'M32 70 62 40', stroke: '#fff', 'stroke-width': 3, opacity: '.4', fill: 'none' })],
  Bolt: (g) => [s('path', { d: 'M56 18 30 54h18l-4 28 26-38H52z', fill: g })],
  Crown: (g) => [s('path', { d: 'M24 68 20 36l16 14 14-22 14 22 16-14-4 32z', fill: g }), s('rect', { x: 24, y: 70, width: 52, height: 7, rx: 3, fill: g })],
  Shield: (g) => [s('path', { d: 'M50 20 76 30v20c0 16-11 26-26 32C35 76 24 66 24 50V30z', fill: g }), s('path', { d: 'M50 20v62C35 76 24 66 24 50V30z', fill: '#fff', opacity: '.18' })],
};

let uid = 0;
/** Готовая «карточка» NFT (квадрат). item: { id, number, rarity, attrs, imageId, collection, supply }. */
export function nftArt(item, { size = 'md', animate = true, label = false } = {}) {
  const a = item.attrs || {};
  const [c1, c2] = a.bg || ['#1b2a49', '#3b5bdb'];
  const id = `n${++uid}`;
  const hue = Number(a.hue) || 0;
  const svg = s('svg', { viewBox: '0 0 100 100', class: 'nft-svg', role: 'img', 'aria-label': `${item.collection || ''} #${item.number}`, preserveAspectRatio: 'xMidYMid slice' });
  const defs = s('defs', {},
    s('linearGradient', { id: `${id}b`, x1: 0, y1: 0, x2: 1, y2: 1 }, s('stop', { offset: '0', 'stop-color': c1 }), s('stop', { offset: '1', 'stop-color': c2 })),
    s('linearGradient', { id: `${id}m`, x1: 0, y1: 0, x2: 1, y2: 1 }, s('stop', { offset: '0', 'stop-color': `hsl(${hue} 90% 72%)` }), s('stop', { offset: '1', 'stop-color': `hsl(${(hue + 50) % 360} 85% 52%)` })),
    s('radialGradient', { id: `${id}g` }, s('stop', { offset: '0', 'stop-color': `hsl(${hue} 100% 75%)`, 'stop-opacity': '.55' }), s('stop', { offset: '1', 'stop-color': `hsl(${hue} 100% 75%)`, 'stop-opacity': '0' })));
  svg.append(defs, s('rect', { width: 100, height: 100, fill: `url(#${id}b)` }));
  // паттерн: символы по сетке; номер паттерна меняет шаг и поворот
  const pn = Number(a.pattern) || 1;
  const step = 16 + (pn % 4) * 3, rot = (pn * 13) % 40 - 20;
  const pat = s('g', { class: 'nft-pat', opacity: '.16', fill: '#fff', 'font-size': 8 + (pn % 3) * 2, 'text-anchor': 'middle', transform: `rotate(${rot} 50 50)` });
  for (let y = -10, row = 0; y < 115; y += step, row++) for (let x = -10 + (row % 2 ? step / 2 : 0); x < 115; x += step) pat.append(s('text', { x, y }, a.symbol || '★'));
  svg.append(pat);
  if (a.aura) svg.append(s('circle', { cx: 50, cy: 50, r: 44, fill: `url(#${id}g)`, class: 'nft-aura' }));
  else if (a.glow) svg.append(s('circle', { cx: 50, cy: 50, r: 36, fill: `url(#${id}g)` }));
  if (!item.imageId) {
    const draw = MODEL_PATHS[a.model] || MODEL_PATHS.Orb;
    svg.append(s('g', { class: 'nft-model' }, draw(`url(#${id}m)`)));
    svg.append(s('text', { x: 50, y: 56, 'text-anchor': 'middle', 'font-size': 18, fill: '#fff', opacity: '.9', 'font-weight': 700 }, a.symbol || ''));
  }
  const box = h('div', { class: `nft nft-${size} r-${item.rarity || 'common'} ${animate ? 'anim' : ''} ${a.shimmer ? 'shimmer' : ''} ${a.aura ? 'aura' : ''}` }, svg);
  if (item.imageId) box.append(h('img', { class: 'nft-img', src: `/api/studio/images/${item.imageId}`, alt: '', loading: 'lazy', decoding: 'async' }));
  if (a.shimmer) box.append(h('span', { class: 'nft-shine' }));
  if (item.number != null) box.append(h('span', { class: 'nft-ribbon', text: item.supply ? `${item.number}/${item.supply}` : `#${item.number}` }));
  if (label) box.append(h('span', { class: 'nft-label', text: item.collection || '' }));
  return box;
}

// ---------- знаки верификации ----------
export const VERIFY_KINDS = {
  developer: { label: () => t('от разработчика'), short: () => t('Разработчик'), c1: '#fbbf24', c2: '#ef4444', c3: '#7c3aed' },
  team: { label: () => t('от команды администрации'), short: () => t('Администрация'), c1: '#38bdf8', c2: '#2563eb', c3: '#1e3a8a' },
  community: { label: () => t('по заявке, одобренной владельцем'), short: () => t('Подтверждён'), c1: '#5eead4', c2: '#10b981', c3: '#047857' },
};

/** Значок верификации: у каждого вида своя форма и цвета. */
export function vbadge(kind, px = 18) {
  const k = VERIFY_KINDS[kind]; if (!k) return null;
  const id = `v${++uid}`;
  const svg = s('svg', { viewBox: '0 0 24 24', width: px, height: px, class: `vbadge vb-${kind}`, role: 'img', 'aria-label': t('Верифицированный аккаунт') + ': ' + k.short() });
  svg.append(s('defs', {}, s('linearGradient', { id, x1: 0, y1: 0, x2: 1, y2: 1 }, s('stop', { offset: '0', 'stop-color': k.c1 }), s('stop', { offset: '.6', 'stop-color': k.c2 }), s('stop', { offset: '1', 'stop-color': k.c3 }))));
  if (kind === 'developer') { // гранёный «кристалл» с угловыми скобками
    svg.append(s('path', { d: 'M12 1.5 21.5 7v10L12 22.5 2.5 17V7z', fill: `url(#${id})` }), s('path', { d: 'M9.5 8.5 6.5 12l3 3.5M14.5 8.5l3 3.5-3 3.5', fill: 'none', stroke: '#fff', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  } else if (kind === 'team') { // щит с галочкой
    svg.append(s('path', { d: 'M12 1.8 20.5 5v6.2c0 5.2-3.6 9.2-8.5 11-4.9-1.8-8.5-5.8-8.5-11V5z', fill: `url(#${id})` }), s('path', { d: 'm8 12 3 3 5-6', fill: 'none', stroke: '#fff', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  } else { // розетка с галочкой
    let d = ''; for (let i = 0; i < 16; i++) { const r = i % 2 ? 8.6 : 10.8, an = (Math.PI * 2 * i) / 16 - Math.PI / 2; d += `${i ? 'L' : 'M'}${(12 + r * Math.cos(an)).toFixed(2)} ${(12 + r * Math.sin(an)).toFixed(2)}`; }
    svg.append(s('path', { d: d + 'z', fill: `url(#${id})` }), s('path', { d: 'm7.8 12.2 3 3 5.4-6', fill: 'none', stroke: '#fff', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  }
  return svg;
}
/** «Аккаунт верифицировано GVVOF …» — подпись под профилем. */
export function verifyNote(kind) {
  const k = VERIFY_KINDS[kind]; if (!k) return null;
  return h('div', { class: `vnote vn-${kind}` }, vbadge(kind, 22), h('div', null,
    h('div', { class: 'vt', text: t('Аккаунт верифицировано GVVOF') + ' · ' + k.label() }),
    h('div', { class: 'hint', text: t('GVVOF — GameVault Verified & Official Fellowship: аккаунту можно доверять, подлинность подтверждена.') })));
}
/** Имя с значком. */
export function nameWithBadge(u, { px = 16 } = {}) {
  const b = vbadge(u.verified, px);
  const n = h('span', { class: `uname ${u.cover?.name ? 'covered' : ''}`, text: u.displayName });
  if (u.cover?.name) n.style.cssText = nameStyle(u.cover.name);
  return h('span', { class: 'nwb' }, n, b ? h('span', { class: 'vb-wrap' }, b) : null);
}

// ---------- фон профиля / имени ----------
const grad = (a, b) => `linear-gradient(135deg, ${a}, ${b})`;
export function coverBg(c) {
  if (!c) return '';
  if (c.kind === 'color') return grad(c.color, c.color2 || c.color);
  if (c.kind === 'nft') return grad(c.bg?.[0] || '#1b2a49', c.bg?.[1] || '#3b5bdb');
  return grad('#2a7cff', '#7c3aed');
}
export function nameStyle(c) {
  return `background:${coverBg(c)};-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent;font-weight:800`;
}
/** Шапка профиля: фон + плавающие символы/подарки вокруг аватара. */
export function coverHeader(c, children) {
  const box = h('div', { class: `pcover ${c ? 'on' : ''}` }, children);
  if (!c) return box;
  box.style.background = coverBg(c);
  const sym = c.kind === 'nft' ? c.symbol : c.kind === 'gift' ? c.art : null;
  if (sym && c.pattern !== false) {
    const dots = h('div', { class: 'pcover-pat', 'aria-hidden': 'true' });
    for (let i = 0; i < 14; i++) dots.append(h('i', { style: `left:${(i * 37) % 96}%;top:${(i * 53) % 90}%;animation-delay:${(i % 7) * -0.9}s;font-size:${16 + (i % 4) * 6}px`, text: sym }));
    box.prepend(dots);
  }
  if (c.name) box.append(h('span', { class: 'pcover-chip', text: c.name }));
  return box;
}
