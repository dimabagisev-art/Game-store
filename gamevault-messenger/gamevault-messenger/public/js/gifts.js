// GameVault Gifts: каталог, отправка, коллекция, подарки в профиле, анимация получения.
import { h, clear, icon, avatar, modal, toast, fmtDay, fmtClock, debounce, sleep } from './ui.js';
import { t } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { sfx } from './sounds.js';

export const RARITIES = ['common', 'rare', 'epic', 'legendary', 'exclusive'];
export const rarityLabel = (r) => ({ common: t('Обычный'), rare: t('Редкий'), epic: t('Эпический'), legendary: t('Легендарный'), exclusive: t('Эксклюзивный') }[r] || r);
export const rarityLabelPlural = (r) => ({ common: t('Обычные'), rare: t('Редкие'), epic: t('Эпические'), legendary: t('Легендарные'), exclusive: t('Эксклюзивные') }[r] || r);
export const categoryLabel = (c) => ({ regular: t('Обычные'), holiday: t('Праздничные'), special: t('Особые') }[c] || c);
const newRid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()).replaceAll('-', '').slice(0, 32);

/** Картинка подарка: загруженное изображение либо эмодзи. */
export function giftArt(g, size = '') {
  const box = h('span', { class: `gbox rar-${g.rarity} anim-${g.anim || 'pop'} ${size}` });
  if (g.imageUrl) box.append(h('img', { class: 'gimg', src: g.imageUrl, alt: g.name, loading: 'lazy', decoding: 'async' }));
  else box.append(h('span', { class: 'gart', 'aria-label': g.name, text: g.art || '🎁' }));
  return box;
}
export const priceLabel = (p) => (p > 0 ? h('span', { class: 'gprice' }, icon('coin', 'ico sm'), ` ${p}`) : h('span', { class: 'gprice free', text: t('Бесплатно') }));
const errToast = (e) => { toast(e.message || t('Ошибка'), { error: true }); sfx.play('error'); };

/** Список людей, которым можно отправить подарок: собеседники личных чатов. */
function peers() {
  const out = [];
  for (const c of S.convs.values()) if (c.kind === 'dm') { const p = C.peerOf(c); if (p && !p.deleted && !p.isBlocked) out.push(p); }
  return out;
}

// ---------- каталог ----------
export async function openCatalog({ toUserId = null } = {}) {
  let q = '', rarity = '', cat = '', free = false, sort = 'default';
  const chips = h('div', { class: 'row chips' });
  const grid = h('div', { class: 'ggrid' });
  const bal = h('span', { class: 'balchip' });
  const search = h('input', { type: 'search', class: 'input', placeholder: t('Поиск подарков'), 'aria-label': t('Поиск подарков') });
  const sortSel = h('select', { 'aria-label': t('Сортировка') },
    [['default', t('По умолчанию')], ['price_asc', t('Дешевле')], ['price_desc', t('Дороже')], ['rarity', t('По редкости')]].map(([v, l]) => h('option', { value: v, text: l })));
  const freeBox = h('input', { type: 'checkbox' });
  const body = h('div', { class: 'stack' },
    h('div', { class: 'row', style: 'justify-content:space-between;flex-wrap:wrap' }, bal, h('button', { class: 'btn small sec', type: 'button', onclick: () => openCollection() }, icon('gift', 'ico sm'), ' ', t('Моя коллекция'))),
    search, chips,
    h('div', { class: 'row', style: 'flex-wrap:wrap' }, sortSel, h('label', { class: 'row', style: 'gap:6px' }, freeBox, t('Только бесплатные'))),
    grid);
  const m = modal({ title: t('Подарки GameVault'), body, wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }] });

  const drawChips = () => {
    clear(chips);
    const mk = (val, label, cur, set) => chips.append(h('button', { type: 'button', class: `btn small ${cur === val ? '' : 'sec'}`, onclick: () => { set(val); drawChips(); load(); } }, label));
    mk('', t('Все'), rarity, (v) => (rarity = v));
    for (const r of RARITIES) mk(r, rarityLabelPlural(r), rarity, (v) => (rarity = v));
    chips.append(h('span', { class: 'hint', text: '·' }));
    for (const [k, l] of [['', t('Любые')], ['holiday', t('Праздничные')]]) chips.append(h('button', { type: 'button', class: `btn small ${cat === k ? '' : 'sec'}`, onclick: () => { cat = k; drawChips(); load(); } }, l));
  };
  async function load() {
    clear(grid).append(h('div', { class: 'spinner', style: 'margin:20px auto' }));
    try {
      const qs = new URLSearchParams({ q, rarity, category: cat, sort, ...(free ? { free: '1' } : {}) });
      const r = await A.get(`/gifts?${qs}`);
      clear(grid);
      if (!r.items.length) grid.append(h('div', { class: 'empty', text: t('Ничего не найдено') }));
      r.items.forEach((g, i) => {
        const card = h('button', { type: 'button', class: `gcard rar-${g.rarity}`, style: `animation-delay:${Math.min(i, 12) * 30}ms`, onclick: () => openSend(g, { toUserId }) },
          giftArt(g, 'lg'), h('div', { class: 'gname', text: g.name }), h('div', { class: 'grar', text: rarityLabel(g.rarity) }), priceLabel(g.price),
          g.stockLeft != null ? h('div', { class: 'hint', text: t('Осталось: {n}', { n: g.stockLeft }) }) : null,
          g.category === 'holiday' ? h('span', { class: 'gtag', text: '🎉' }) : null);
        grid.append(card);
      });
    } catch (e) { clear(grid).append(h('div', { class: 'err', text: e.message })); }
  }
  async function drawBal() { try { const w = await A.get('/wallet'); clear(bal).append(icon('coin', 'ico sm'), ` ${w.balance} GVC`); bal.onclick = () => import('./wallet.js').then((x) => x.openWallet()); } catch { /* офлайн */ } }
  search.addEventListener('input', debounce(() => { q = search.value.trim(); load(); }, 250));
  sortSel.addEventListener('change', () => { sort = sortSel.value; load(); });
  freeBox.addEventListener('change', () => { free = freeBox.checked; load(); });
  drawChips(); drawBal(); load();
  const off = () => drawBal();
  document.addEventListener('gvm-wallet', off);
  const orig = m.close; m.close = () => { document.removeEventListener('gvm-wallet', off); orig(); };
  return m;
}

// ---------- отправка ----------
export async function openSend(gift, { toUserId = null } = {}) {
  let wallet;
  try { wallet = await A.get('/wallet'); } catch (e) { return errToast(e); }
  const rid = newRid();
  const list = peers();
  const sel = h('select', { 'aria-label': t('Получатель') }, [h('option', { value: '', text: t('— выберите получателя —') }), ...list.map((p) => h('option', { value: p.id, text: `${p.displayName} (@${p.username})`, selected: p.id === toUserId }))]);
  const msg = h('textarea', { rows: 2, maxlength: wallet.giftMessageMax, placeholder: t('Короткое сообщение к подарку (необязательно)') });
  const counter = h('div', { class: 'hint', style: 'text-align:right' });
  msg.addEventListener('input', () => { counter.textContent = `${msg.value.length}/${wallet.giftMessageMax}`; });
  const enough = wallet.balance >= gift.price;
  const preview = h('div', { class: 'gpreview' }, giftArt(gift, 'xl'), h('div', { class: 'gname big', text: gift.name }), h('div', { class: `grar rar-${gift.rarity}`, text: rarityLabel(gift.rarity) }), gift.description ? h('p', { class: 'hint', text: gift.description }) : null,
    h('div', { class: 'row', style: 'justify-content:center;gap:12px' }, priceLabel(gift.price), h('span', { class: 'hint', text: t('Ваш баланс: {n} GVC', { n: wallet.balance }) })),
    !enough ? h('div', { class: 'notice bad', text: t('Не хватает GVC для этого подарка.') }) : null);
  const m = modal({ title: t('Отправить подарок'), body: h('div', { class: 'stack' }, preview, sel, msg, counter,
    h('div', { class: 'hint', text: t('Сообщение к подарку не шифруется сквозным шифрованием — не пишите в нём личные данные.') })), actions: [
    { label: gift.price > 0 ? t('Отправить за {n} GVC', { n: gift.price }) : t('Отправить бесплатно'), onClick: async (close) => {
      if (!sel.value) { toast(t('Выберите получателя'), { error: true }); return false; }
      try {
        const r = await A.post('/gifts/send', { toUserId: Number(sel.value), giftId: gift.id, message: msg.value.trim() || undefined, requestId: rid });
        sfx.play(gift.price > 0 ? 'coin' : 'ok');
        toast(t('Подарок отправлен'));
        document.dispatchEvent(new Event('gvm-wallet')); emit('wallet');
        sendBurst(gift);
        return true;
      } catch (e) { errToast(e); if (e.status === 402) { close(); import('./wallet.js').then((x) => x.openWallet()); } return false; }
    } },
    { label: t('Отмена'), kind: 'sec' }] });
  return m;
}

function sendBurst(gift) {
  const el = h('div', { class: 'giftfx burst', 'aria-hidden': 'true' }, giftArt(gift, 'xl'));
  document.body.append(el);
  setTimeout(() => el.remove(), 1400);
}

// ---------- коллекция ----------
export async function openCollection() {
  let tab = 'mine', q = '', rarity = '';
  const tabs = h('div', { class: 'row chips' });
  const filters = h('div', { class: 'row chips' });
  const search = h('input', { type: 'search', class: 'input', placeholder: t('Поиск по коллекции'), 'aria-label': t('Поиск по коллекции') });
  const grid = h('div', { class: 'ggrid' });
  const body = h('div', { class: 'stack' }, tabs, search, filters, grid);
  const m = modal({ title: t('Мои подарки'), body, wide: true, actions: [{ label: t('Каталог'), kind: 'sec', onClick: () => { openCatalog(); } }, { label: t('Закрыть'), kind: 'sec' }] });
  const drawTabs = () => {
    clear(tabs);
    for (const [k, l] of [['mine', t('Коллекция')], ['received', t('Получено')], ['sent', t('Отправлено')]]) tabs.append(h('button', { type: 'button', class: `btn small ${tab === k ? '' : 'sec'}`, onclick: () => { tab = k; drawTabs(); load(); } }, l));
    clear(filters);
    if (tab === 'mine') for (const [k, l] of [['', t('Все')], ...RARITIES.map((r) => [r, rarityLabelPlural(r)])]) filters.append(h('button', { type: 'button', class: `btn small ${rarity === k ? '' : 'sec'}`, onclick: () => { rarity = k; drawTabs(); load(); } }, l));
    search.hidden = tab !== 'mine';
  };
  async function load() {
    clear(grid).append(h('div', { class: 'spinner', style: 'margin:20px auto' }));
    try {
      if (tab === 'mine') {
        const r = await A.get(`/gifts/mine?q=${encodeURIComponent(q)}&rarity=${rarity}`);
        clear(grid);
        if (!r.items.length) grid.append(h('div', { class: 'empty', text: t('Здесь пока пусто. Получайте подарки от друзей или загляните в каталог!') }));
        for (const g of r.items) grid.append(h('button', { type: 'button', class: `gcard rar-${g.rarity} ${g.hidden ? 'dim' : ''}`, onclick: () => openOwned(g, () => load()) },
          giftArt(g, 'lg'), h('div', { class: 'gname', text: g.name }), h('div', { class: 'grar', text: rarityLabel(g.rarity) }),
          g.hidden ? h('div', { class: 'hint' }, icon('lock', 'ico sm'), ' ', t('Скрыт из профиля')) : null, !g.seen ? h('span', { class: 'gtag new', text: t('Новое') }) : null));
        if (r.items.some((g) => !g.seen)) A.post('/gifts/mine/seen').catch(() => {});
      } else {
        const r = await A.get(`/gifts/history?dir=${tab === 'sent' ? 'sent' : 'received'}`);
        clear(grid);
        grid.className = 'stack';
        if (!r.items.length) grid.append(h('div', { class: 'empty', text: t('История пуста') }));
        for (const x of r.items) grid.append(h('div', { class: 'hrow' }, giftArt(x, 'sm'),
          h('div', { class: 'grow' }, h('div', { class: 'gname', text: x.name }),
            h('div', { class: 'hint', text: `${tab === 'sent' ? t('Кому') : t('От кого')}: ${x.other ? x.other.displayName : t('GameVault')} · ${fmtDay(x.createdAt)}, ${fmtClock(x.createdAt)}` }),
            x.message ? h('div', { class: 'gmsg', text: `«${x.message}»` }) : null),
          h('div', { class: 'hint' }, x.kind === 'transfer' ? t('Передача') : x.kind === 'admin' ? t('От администрации') : x.price > 0 ? `${x.price} GVC` : t('Бесплатно'))));
      }
      if (tab === 'mine') grid.className = 'ggrid';
    } catch (e) { clear(grid).append(h('div', { class: 'err', text: e.message })); }
  }
  search.addEventListener('input', debounce(() => { q = search.value.trim(); load(); }, 250));
  drawTabs(); load();
  return m;
}

async function senderName(g) {
  if (g.senderId == null) return t('Администрация GameVault');
  try { return (await C.getUser(g.senderId)).displayName; } catch { return '…'; }
}

export async function openOwned(g, onChange) {
  const from = await senderName(g);
  const hideBox = h('input', { type: 'checkbox', checked: !g.hidden });
  hideBox.addEventListener('change', async () => {
    try { await A.patch(`/gifts/mine/${g.id}`, { hidden: !hideBox.checked }); g.hidden = !hideBox.checked; toast(g.hidden ? t('Подарок скрыт из профиля') : t('Подарок виден в профиле')); onChange?.(); }
    catch (e) { hideBox.checked = !hideBox.checked; errToast(e); }
  });
  const body = h('div', { class: 'stack gpreview' }, giftArt(g, 'xl'), h('div', { class: 'gname big', text: g.name }), h('div', { class: `grar rar-${g.rarity}`, text: rarityLabel(g.rarity) }),
    g.description ? h('p', { class: 'hint', text: g.description }) : null,
    h('div', { class: 'hint', text: `${t('От кого')}: ${from} · ${fmtDay(g.receivedAt)}, ${fmtClock(g.receivedAt)}` }),
    g.message ? h('div', { class: 'gmsg', text: `«${g.message}»` }) : null,
    h('label', { class: 'row', style: 'justify-content:center;gap:8px' }, hideBox, t('Показывать в моём профиле')));
  const actions = [];
  if (g.transferable) actions.push({ label: t('Передать'), kind: 'sec', onClick: () => { openTransfer(g, onChange); } });
  actions.push({ label: t('Закрыть'), kind: 'sec' });
  return modal({ title: g.name, body, actions });
}

function openTransfer(g, onChange) {
  const list = peers();
  const sel = h('select', { 'aria-label': t('Получатель') }, [h('option', { value: '', text: t('— выберите получателя —') }), ...list.map((p) => h('option', { value: p.id, text: `${p.displayName} (@${p.username})` }))]);
  const msg = h('textarea', { rows: 2, maxlength: 140, placeholder: t('Короткое сообщение (необязательно)') });
  modal({ title: t('Передать подарок'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Подарок перейдёт к выбранному человеку и исчезнет из вашей коллекции. Вернуть его можно только если он передаст его обратно.') }), sel, msg),
    actions: [{ label: t('Передать'), onClick: async () => {
      if (!sel.value) { toast(t('Выберите получателя'), { error: true }); return false; }
      try { await A.post(`/gifts/mine/${g.id}/transfer`, { toUserId: Number(sel.value), message: msg.value.trim() || undefined }); toast(t('Подарок передан')); sfx.play('ok'); onChange?.(); }
      catch (e) { errToast(e); return false; }
    } }, { label: t('Отмена'), kind: 'sec' }] });
}

// ---------- подарки в профиле ----------
export function profileGifts(userId, { self = false } = {}) {
  const box = h('div', { class: 'profgifts', hidden: true });
  A.get(`/users/${userId}/gifts`).then((r) => {
    if (!r.items.length) return;
    box.hidden = false;
    box.append(h('div', { class: 'hint', style: 'text-align:center', text: t('Подарки: {n}', { n: r.total ?? r.items.length }) }));
    const row = h('div', { class: 'gstrip' });
    for (const g of r.items.slice(0, 24)) row.append(h('button', { type: 'button', class: `gmini rar-${g.rarity}`, title: `${g.name} · ${rarityLabel(g.rarity)}`, onclick: () => (self ? openOwned(g) : openPublicGift(g)) }, giftArt(g, 'md')));
    box.append(row);
  }).catch(() => {});
  return box;
}
function openPublicGift(g) {
  modal({ title: g.name, body: h('div', { class: 'stack gpreview' }, giftArt(g, 'xl'), h('div', { class: 'gname big', text: g.name }), h('div', { class: `grar rar-${g.rarity}`, text: rarityLabel(g.rarity) }), g.description ? h('p', { class: 'hint', text: g.description }) : null), actions: [{ label: t('Закрыть'), kind: 'sec' }] });
}

// ---------- анимация получения ----------
let showing = false;
const queue = [];
export async function showReceived(ev) {
  queue.push(ev);
  if (showing) return;
  showing = true;
  while (queue.length) { await playReceive(queue.shift()); }
  showing = false;
}
async function playReceive(ev) {
  let from = t('Администрация GameVault');
  if (ev.from != null) { try { from = (await C.getUser(ev.from)).displayName; } catch { from = '…'; } }
  const g = { name: ev.name, art: ev.art, rarity: ev.rarity, anim: ev.anim, imageUrl: ev.imageUrl };
  const conf = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  const colors = ['#f59e0b', '#ec4899', '#22c55e', '#3b82f6', '#a855f7', '#ef4444'];
  const n = ev.rarity === 'legendary' || ev.rarity === 'exclusive' ? 60 : 30;
  for (let i = 0; i < n; i++) conf.append(h('i', { style: `left:${Math.random() * 100}%;background:${colors[i % colors.length]};animation-delay:${Math.random() * 0.6}s;animation-duration:${1.6 + Math.random() * 1.4}s;--dx:${(Math.random() - 0.5) * 160}px` }));
  const done = new Promise((res) => {
    const el = h('div', { class: 'giftfx recv', role: 'alertdialog', 'aria-label': t('Вы получили подарок'), onclick: () => { el.remove(); res(); } }, conf,
      h('div', { class: 'giftcard' }, h('div', { class: 'hint', text: t('Вам подарок!') }), giftArt(g, 'xxl'), h('div', { class: 'gname big', text: g.name }), h('div', { class: `grar rar-${g.rarity}`, text: rarityLabel(g.rarity) }),
        h('div', { text: t('От: {name}', { name: from }) }), ev.message ? h('div', { class: 'gmsg', text: `«${ev.message}»` }) : null,
        h('div', { class: 'row', style: 'justify-content:center;margin-top:10px' }, h('button', { class: 'btn small', type: 'button', onclick: (e) => { e.stopPropagation(); el.remove(); res(); openCollection(); } }, t('В коллекцию')), h('button', { class: 'btn small sec', type: 'button' }, t('Закрыть')))));
    document.body.append(el);
    setTimeout(() => { el.remove(); res(); }, 9000);
  });
  sfx.play('gift');
  await done;
  await sleep(150);
}
