// Кошелёк GameVault Coins (GVC). Баланс всегда берётся с сервера; в браузере он нигде не хранится.
import { h, clear, icon, modal, toast, fmtDay, fmtClock } from './ui.js';
import { t, tr } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { sfx } from './sounds.js';
import { openCatalog, openCollection } from './gifts.js';

export const txKindLabel = (k) => ({
  bonus: t('Бонус'), purchase: t('Покупка подарка'), refund: t('Возврат'), transfer_in: t('Входящий перевод'), transfer_out: t('Исходящий перевод'),
  admin_credit: t('Начисление администрацией'), admin_debit: t('Списание администрацией'),
}[k] || k);

/** Плавный счёт числа — маленькая анимация кошелька. */
function countUp(el, to, from = 0) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || from === to) { el.textContent = String(to); return; }
  const t0 = performance.now(), dur = 700;
  const step = (now) => { const k = Math.min(1, (now - t0) / dur); el.textContent = String(Math.round(from + (to - from) * (1 - (1 - k) ** 3))); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

let lastShown = null; // последний показанный баланс: анимируем только реальное изменение

export async function openWallet() {
  let w;
  try { w = await A.get('/wallet'); } catch (e) { toast(e.message, { error: true }); return; }
  const balEl = h('span', { class: 'bignum', text: '0' });
  const stats = h('div', { class: 'hint' });
  const dailyBtn = h('button', { class: 'btn', type: 'button' });
  const list = h('div', { class: 'stack' });
  const more = h('button', { class: 'btn sec small', type: 'button', hidden: true, text: t('Показать ещё') });
  let next = null, shown = 0;

  const card = h('div', { class: 'walletcard' }, h('div', { class: 'row', style: 'gap:10px;align-items:center' }, h('span', { class: 'coinspin' }, icon('coin', 'ico xl')), h('div', null, h('div', { class: 'hint', text: t('Ваш баланс') }), h('div', null, balEl, ' ', h('span', { class: 'hint', text: 'GVC' })))), stats,
    h('div', { class: 'hint', text: t('GVC — внутренняя виртуальная валюта GameVault. Это не реальные деньги: вывести или купить за деньги её нельзя.') }));
  const actions = h('div', { class: 'row', style: 'flex-wrap:wrap' }, dailyBtn,
    h('button', { class: 'btn sec', type: 'button', onclick: () => { m.close(); openCatalog(); } }, icon('gift', 'ico sm'), ' ', t('Каталог подарков')),
    h('button', { class: 'btn sec', type: 'button', onclick: () => { m.close(); openCollection(); } }, t('Мои подарки')),
    w.transfers.enabled ? h('button', { class: 'btn sec', type: 'button', onclick: () => openTransfer(w, () => refresh()) }, t('Перевод')) : null);
  const m = modal({ title: t('Кошелёк'), wide: true, body: h('div', { class: 'stack' }, (S.me?.restrictions || []).some(r => (r.reason || '').startsWith('Карантин до проверки электронной почты') && (!r.expiresAt || Date.parse(r.expiresAt)>Date.now())) ? h('div', { class: 'banner bad', text: '🔒 Карантин аккаунта. Кошелёк заморожен администрацией. Обратитесь в поддержку.' }) : null, card, actions, h('h3', { text: t('История операций') }), list, more), actions: [{ label: t('Закрыть'), kind: 'sec' }] });

  function drawTop(prev = lastShown ?? w.balance) {
    countUp(balEl, w.balance, prev);
    lastShown = w.balance;
    stats.textContent = t('Получено всего: {a} · Потрачено: {b}', { a: w.earned, b: w.spent });
    dailyBtn.disabled = !w.daily.enabled || w.daily.claimed;
    dailyBtn.textContent = !w.daily.enabled ? t('Ежедневный бонус отключён') : w.daily.claimed ? t('Бонус на сегодня получен') : t('Забрать ежедневный бонус: +{n} GVC', { n: w.daily.amount });
    dailyBtn.classList.toggle('pulse', w.daily.enabled && !w.daily.claimed);
  }
  dailyBtn.onclick = async () => {
    dailyBtn.disabled = true;
    try { const r = await A.post('/wallet/daily'); const prev = w.balance; w = { ...w, ...r, daily: { ...w.daily, claimed: true } }; sfx.play('coin'); toast(t('Бонус получен!')); drawTop(prev); loadTx(true); emit('wallet'); }
    catch (e) { toast(e.message, { error: true }); await refresh(); }
  };
  async function refresh() { const prev = w.balance; w = await A.get('/wallet'); drawTop(prev); loadTx(true); }
  async function loadTx(reset) {
    if (reset) { next = null; shown = 0; clear(list); }
    try {
      const r = await A.get(`/wallet/transactions?limit=20${next ? `&before=${next}` : ''}`);
      if (!r.items.length && !shown) list.append(h('div', { class: 'empty', text: t('Операций пока нет') }));
      for (const x of r.items) { shown++; list.append(txRow(x)); }
      next = r.next; more.hidden = !next;
    } catch (e) { list.append(h('div', { class: 'err', text: e.message })); }
  }
  more.onclick = () => loadTx(false);
  drawTop(); loadTx(true);
  const onW = () => refresh().catch(() => {});
  document.addEventListener('gvm-wallet', onW);
  const orig = m.close; m.close = () => { document.removeEventListener('gvm-wallet', onW); orig(); };
  return m;
}

function txRow(x) {
  const plus = x.direction > 0;
  return h('div', { class: 'hrow tx' }, h('div', { class: `txico ${plus ? 'plus' : 'minus'}` }, plus ? '+' : '−'),
    h('div', { class: 'grow' }, h('div', { class: 'gname', text: txKindLabel(x.kind) }), x.reason ? h('div', { class: 'hint', text: tr(x.reason) }) : null,
      h('div', { class: 'hint', text: `${fmtDay(x.createdAt)}, ${fmtClock(x.createdAt)} · № ${x.id.slice(0, 8)}` })),
    h('div', { style: 'text-align:right' }, h('div', { class: plus ? 'ok b' : 'bad b', text: `${plus ? '+' : '−'}${x.amount}` }), h('div', { class: 'hint', text: `= ${x.balanceAfter}` })));
}

function openTransfer(w, done) {
  const peers = [];
  for (const c of S.convs.values()) if (c.kind === 'dm') { const p = C.peerOf(c); if (p && !p.deleted && !p.isBlocked) peers.push(p); }
  const sel = h('select', { 'aria-label': t('Получатель') }, [h('option', { value: '', text: t('— выберите получателя —') }), ...peers.map((p) => h('option', { value: p.id, text: `${p.displayName} (@${p.username})` }))]);
  const amount = h('input', { type: 'number', min: 1, max: w.transfers.max, step: 1, inputmode: 'numeric', placeholder: t('Сумма, GVC') });
  const rid = (crypto.randomUUID?.() || String(Math.random())).replaceAll('-', '').slice(0, 32);
  modal({ title: t('Перевод GVC'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Лимит одного перевода: {n} GVC. Переводите только людям, которых знаете: GVC нельзя вернуть без их согласия.', { n: w.transfers.max }) }), sel, amount),
    actions: [{ label: t('Перевести'), onClick: async () => {
      if (!sel.value) { toast(t('Выберите получателя'), { error: true }); return false; }
      try { await A.post('/wallet/transfer', { toUserId: Number(sel.value), amount: Number(amount.value), requestId: rid }); sfx.play('coin'); toast(t('Перевод выполнен')); done?.(); emit('wallet'); }
      catch (e) { toast(e.message, { error: true }); return false; }
    } }, { label: t('Отмена'), kind: 'sec' }] });
}
