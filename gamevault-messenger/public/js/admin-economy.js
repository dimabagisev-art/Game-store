// Админ-панель: экономика GVC и каталог подарков. Права проверяются на сервере (economy.* и gifts.manage).
import { h, clear, icon, modal, toast, confirmBox, fileToBytes } from './ui.js';
import { t } from './i18n.js';
import { S } from './state.js';
import * as A from './api.js';
import { can, fmtDt, toLocalInput, fromLocalInput } from './labels.js';
import { RARITIES, rarityLabel, categoryLabel, giftArt } from './gifts.js';
import { txKindLabel } from './wallet.js';

const errToast = (e) => toast(e.message, { error: true });
const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
const sel = (opts, value = '') => h('select', null, opts.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value), text: l })));
const ANIM_LABELS = () => ({ pop: t('Всплытие'), float: t('Парение'), shine: t('Блеск'), launch: t('Взлёт'), confetti: t('Конфетти'), fireworks: t('Салют'), spin: t('Вращение') });

/** Поле «пользователь»: ввод имени, @username или #id → выбор из найденных. */
function userPicker(onPick) {
  const inp = h('input', { type: 'search', class: 'input', placeholder: t('Имя, @username или #номер'), 'aria-label': t('Пользователь') });
  const res = h('div', { class: 'hint' });
  const chosen = { id: null };
  let timer;
  inp.addEventListener('input', () => {
    clearTimeout(timer); chosen.id = null; onPick?.(null);
    timer = setTimeout(async () => {
      const q = inp.value.trim(); if (q.length < 2) { res.textContent = ''; return; }
      try {
        const r = await A.get(`/admin/users?q=${encodeURIComponent(q)}&limit=6`);
        clear(res);
        for (const u of r.items) res.append(h('button', { type: 'button', class: 'btn small sec', style: 'margin:2px', onclick: () => { chosen.id = u.id; chosen.name = u.username; inp.value = `@${u.username} (#${u.id})`; clear(res); onPick?.(u); } }, `@${u.username} · #${u.id}`));
        if (!r.items.length) res.textContent = t('Ничего не найдено');
      } catch (e) { res.textContent = e.message; }
    }, 250);
  });
  return { el: h('div', { class: 'stack', style: 'gap:4px' }, inp, res), chosen };
}

// ---------- Экономика ----------
export async function viewEconomy(pane) {
  const canAdjust = can(S.me, 'economy.adjust'), canSet = can(S.me, 'economy.settings');
  const stats = h('div', { class: 'stats' });
  const sub = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div', { class: 'stack' });
  let view = 'tx';
  pane.append(stats, sub, body);
  const s = await A.get('/admin/economy/stats');
  const items = [[t('Кошельков'), s.wallets], [t('В обращении, GVC'), s.supply], [t('Начислено всего'), s.earned], [t('Потрачено всего'), s.spent], [t('Операций за 24 ч'), s.tx24h], [t('Подарков отправлено'), s.giftsSent], [t('Подарков за 24 ч'), s.giftsSent24h], [t('GVC на подарки'), s.giftSpend]];
  stats.append(...items.map(([l, v]) => h('div', { class: 'stat' }, h('b', { text: String(v) }), h('span', { text: l }))));
  const defs = [['tx', t('Операции')], ...(canAdjust ? [['adjust', t('Начислить / списать')]] : []), ['susp', t('Подозрительные')], ['top', t('Статистика подарков')], ['cfg', t('Настройки')]];
  const draw = () => {
    clear(sub).append(...defs.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(view === k), onclick: () => { view = k; draw(); } }, l)));
    clear(body);
    ({ tx: txView, adjust: adjustView, susp: suspView, top: topView, cfg: cfgView }[view])(body).catch(errToast);
  };
  async function txView(el) {
    let userId = null, kind = '', page = 1;
    const list = h('div', { class: 'stack' }), pager = h('div', { class: 'row' });
    const kindSel = sel([['', t('Все типы')], ...['bonus', 'purchase', 'refund', 'transfer_in', 'transfer_out', 'admin_credit', 'admin_debit'].map((k) => [k, txKindLabel(k)])]);
    const pick = userPicker((u) => { userId = u?.id || null; page = 1; load(); });
    kindSel.addEventListener('change', () => { kind = kindSel.value; page = 1; load(); });
    el.append(h('div', { class: 'row', style: 'flex-wrap:wrap' }, h('div', { style: 'flex:1;min-width:200px' }, pick.el), kindSel), list, pager);
    async function load() {
      const r = await A.get(`/admin/economy/transactions?page=${page}${userId ? `&userId=${userId}` : ''}${kind ? `&kind=${kind}` : ''}`);
      clear(list);
      if (!r.items.length) list.append(h('div', { class: 'empty', text: t('Операций нет') }));
      for (const x of r.items) list.append(h('div', { class: 'hrow tx' }, h('div', { class: `txico ${x.direction > 0 ? 'plus' : 'minus'}`, text: x.direction > 0 ? '+' : '−' }),
        h('div', { class: 'grow' }, h('div', { class: 'gname', text: `@${x.username} · ${txKindLabel(x.kind)}` }), h('div', { class: 'hint', text: [x.reason, fmtDt(x.createdAt), `№ ${x.id.slice(0, 8)}`, x.actorId ? `${t('Админ')} #${x.actorId}` : ''].filter(Boolean).join(' · ') })),
        h('div', { style: 'text-align:right' }, h('b', { text: `${x.direction > 0 ? '+' : '−'}${x.amount}` }), h('div', { class: 'hint', text: `= ${x.balanceAfter}` })),
        x.kind === 'purchase' && canAdjust ? h('button', { class: 'btn small sec', type: 'button', onclick: () => refund(x, load) }, t('Вернуть')) : null));
      clear(pager).append(h('button', { class: 'btn small sec', disabled: page <= 1, onclick: () => { page--; load(); } }, '←'), h('span', { class: 'hint', text: `${page} / ${Math.max(1, Math.ceil(r.total / r.limit))}` }), h('button', { class: 'btn small sec', disabled: page * r.limit >= r.total, onclick: () => { page++; load(); } }, '→'));
    }
    await load();
  }
  function refund(x, done) {
    const reason = h('input', { class: 'input', maxlength: 300, placeholder: t('Причина возврата (обязательно)') });
    modal({ title: t('Возврат покупки'), body: h('div', { class: 'stack' }, h('p', { text: t('Вернуть {n} GVC пользователю @{u}? Подаренный подарок будет изъят.', { n: x.amount, u: x.username }) }), reason),
      actions: [{ label: t('Вернуть'), onClick: async () => { try { await A.post('/admin/economy/refund', { txId: x.id, reason: reason.value }); toast(t('Возврат выполнен')); done?.(); } catch (e) { errToast(e); return false; } } }, { label: t('Отмена'), kind: 'sec' }] });
  }
  async function adjustView(el) {
    const pick = userPicker(async (u) => { info.textContent = ''; if (u) { try { const w = await A.get(`/admin/economy/wallet/${u.id}`); info.textContent = t('Баланс @{u}: {n} GVC', { u: w.user.username, n: w.balance }); } catch (e) { info.textContent = e.message; } } });
    const info = h('div', { class: 'hint' });
    const type = sel([['credit', t('Начислить')], ['debit', t('Списать')]]);
    const amount = h('input', { type: 'number', min: 1, step: 1, class: 'input', inputmode: 'numeric' });
    const reason = h('textarea', { rows: 2, maxlength: 300, placeholder: t('Причина (обязательно, попадёт в журнал)') });
    el.append(h('div', { class: 'notice' }, icon('shield'), ' ', t('Каждая операция записывается в журнал: кто, когда, сколько и почему. Свой баланс менять нельзя.')),
      field(t('Пользователь'), pick.el), info, field(t('Операция'), type), field(t('Сумма, GVC'), amount), field(t('Причина'), reason),
      h('button', { class: 'btn', type: 'button', onclick: async (e) => {
        const btn = e.currentTarget; // после await currentTarget обнуляется, поэтому запоминаем кнопку сразу
        if (!pick.chosen.id) return toast(t('Выберите пользователя'), { error: true });
        if (!(await confirmBox(t('Подтвердите операцию'), `${type.value === 'credit' ? t('Начислить') : t('Списать')} ${amount.value} GVC — @${pick.chosen.name}`, { danger: type.value === 'debit' }))) return;
        btn.disabled = true;
        try { await A.post('/admin/economy/adjust', { userId: pick.chosen.id, type: type.value, amount: Number(amount.value), reason: reason.value }); toast(t('Готово')); amount.value = ''; reason.value = ''; } catch (er) { errToast(er); }
        btn.disabled = false;
      } }, t('Выполнить')));
  }
  async function suspView(el) {
    const r = await A.get('/admin/economy/suspicious');
    el.append(h('div', { class: 'hint', text: t('Пороги: крупная операция от {a} GVC, всплеск — {b} операций за час.', { a: r.thresholds.amount, b: r.thresholds.burst }) }));
    const sec = (title, rows, row) => { el.append(h('h3', { text: title })); if (!rows.length) el.append(h('div', { class: 'hint', text: t('Ничего подозрительного') })); rows.forEach((x) => el.append(row(x))); };
    sec(t('Крупные операции'), r.large, (x) => h('div', { class: 'hrow' }, h('div', { class: 'grow' }, `@${x.username} · ${txKindLabel(x.kind)}`, h('div', { class: 'hint', text: `${x.reason || ''} ${fmtDt(x.createdAt)}` })), h('b', { text: `${x.amount} GVC` })));
    sec(t('Частые операции за час'), r.burst, (x) => h('div', { class: 'hrow' }, h('div', { class: 'grow', text: `@${x.username} (#${x.userId})` }), h('b', { text: String(x.count) })));
    sec(t('Взаимные переводы между двумя аккаунтами за сутки'), r.loops, (x) => h('div', { class: 'hrow' }, h('div', { class: 'grow', text: `#${x.a} ⇄ #${x.b}` }), h('b', { text: String(x.count) })));
  }
  async function topView(el) {
    el.append(h('h3', { text: t('Самые популярные подарки') }), ...(s.topGifts.length ? s.topGifts.map((g) => h('div', { class: 'hrow' }, h('span', { class: 'gart', text: g.art || '🎁' }), h('div', { class: 'grow', text: g.name }), h('b', { text: String(g.sold) }))) : [h('div', { class: 'hint', text: t('Пока нет данных') })]),
      h('h3', { text: t('Подарки у пользователей по редкости') }), ...RARITIES.map((r) => h('div', { class: 'hrow' }, h('div', { class: 'grow', text: rarityLabel(r) }), h('b', { text: String(s.byRarity[r] || 0) }))));
  }
  async function cfgView(el) {
    const r = await A.get('/admin/economy/settings');
    const LAB = { enabled: t('Экономика включена (1/0)'), welcome_bonus: t('Приветственный бонус, GVC'), daily_bonus: t('Ежедневный бонус, GVC'), daily_bonus_enabled: t('Ежедневный бонус включён (1/0)'),
      transfers_enabled: t('Переводы между пользователями (1/0)'), transfer_max: t('Максимум одного перевода'), transfer_daily_max: t('Максимум переводов в сутки'), free_gifts_per_day: t('Бесплатных подарков в сутки'),
      gifts_per_hour: t('Подарков в час на пользователя'), suspicious_amount: t('Порог «крупной» операции'), suspicious_burst: t('Порог частых операций в час'), gift_message_max: t('Длина сообщения к подарку') };
    const inputs = {};
    for (const [k, l] of Object.entries(LAB)) { inputs[k] = h('input', { type: 'number', class: 'input', min: 0, value: r.settings[k], disabled: !canSet }); el.append(field(l, inputs[k])); }
    if (!canSet) el.append(h('div', { class: 'hint', text: t('Изменять настройки экономики может только владелец или роль с правом «Настройки экономики».') }));
    else {
      const reason = h('input', { class: 'input', maxlength: 300, placeholder: t('Причина изменения (обязательно)') });
      el.append(field(t('Причина'), reason), h('button', { class: 'btn', type: 'button', onclick: async () => {
        try { await A.put('/admin/economy/settings', { settings: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, Number(i.value)])), reason: reason.value }); toast(t('Сохранено')); reason.value = ''; } catch (e) { errToast(e); }
      } }, t('Сохранить')));
    }
  }
  draw();
}

// ---------- Подарки ----------
export async function viewGifts(pane) {
  const list = h('div', { class: 'stack' });
  const hist = h('div', { class: 'stack' });
  pane.append(h('div', { class: 'row', style: 'flex-wrap:wrap' }, h('button', { class: 'btn', type: 'button', onclick: () => editGift(null) }, icon('plus', 'ico sm'), ' ', t('Новый подарок')), h('button', { class: 'btn sec', type: 'button', onclick: grantGift }, t('Выдать подарок пользователю'))), list, h('h3', { text: t('История отправленных подарков') }), hist);
  async function load() {
    const r = await A.get('/admin/gifts');
    clear(list);
    const now = new Date().toISOString();
    for (const g of r.items) {
      const live = g.enabled && (!g.availableFrom || g.availableFrom <= now) && (!g.availableUntil || g.availableUntil >= now);
      list.append(h('div', { class: `hrow ${g.enabled ? '' : 'dim'}` }, giftArt(g, 'sm'),
        h('div', { class: 'grow' }, h('div', { class: 'gname', text: g.name }), h('div', { class: 'hint', text: [rarityLabel(g.rarity), categoryLabel(g.category), g.price > 0 ? `${g.price} GVC` : t('Бесплатно'), g.adminOnly ? t('только админ') : '', g.stockLimit != null ? t('тираж {a}/{b}', { a: g.soldCount, b: g.stockLimit }) : `${t('продано')}: ${g.soldCount}`, live ? '' : t('не продаётся'), g.availableUntil ? `${t('до')} ${fmtDt(g.availableUntil)}` : ''].filter(Boolean).join(' · ') })),
        h('button', { class: 'btn small sec', type: 'button', onclick: () => editGift(g) }, t('Изменить'))));
    }
    const hh = await A.get('/admin/gifts/history');
    clear(hist);
    for (const x of hh.items.slice(0, 30)) hist.append(h('div', { class: 'hrow' }, h('span', { class: 'gart', text: x.art || '🎁' }), h('div', { class: 'grow' }, h('div', { text: `${x.name} · ${x.kind}` }), h('div', { class: 'hint', text: `${x.from ? '@' + x.from : t('Админ')} → @${x.to || '?'} · ${fmtDt(x.createdAt)}` })),
      x.kind === 'send' || x.kind === 'transfer' || x.kind === 'admin' ? h('button', { class: 'btn small sec', type: 'button', onclick: () => revoke(x) }, t('Изъять')) : null));
  }
  function revoke(x) {
    const reason = h('input', { class: 'input', maxlength: 300, placeholder: t('Причина (обязательно)') });
    modal({ title: t('Изъять подарок'), body: h('div', { class: 'stack' }, h('p', { text: t('Подарок «{name}» будет изъят у текущего владельца.', { name: x.name }) }), reason),
      actions: [{ label: t('Изъять'), onClick: async () => { try { await A.post('/admin/gifts/revoke', { userGiftId: x.userGiftId, reason: reason.value }); toast(t('Готово')); load(); } catch (e) { errToast(e); return false; } } }, { label: t('Отмена'), kind: 'sec' }] });
  }
  async function grantGift() {
    const r = await A.get('/admin/gifts');
    const pick = userPicker();
    const gsel = sel(r.items.map((g) => [g.id, `${g.art || ''} ${g.name} · ${rarityLabel(g.rarity)}`]));
    const msg = h('input', { class: 'input', maxlength: 140, placeholder: t('Сообщение (необязательно)') });
    const reason = h('input', { class: 'input', maxlength: 300, placeholder: t('Причина выдачи (обязательно)') });
    modal({ title: t('Выдать подарок'), body: h('div', { class: 'stack' }, field(t('Пользователь'), pick.el), field(t('Подарок'), gsel), field(t('Сообщение'), msg), field(t('Причина'), reason)),
      actions: [{ label: t('Выдать'), onClick: async () => {
        if (!pick.chosen.id) { toast(t('Выберите пользователя'), { error: true }); return false; }
        try { await A.post('/admin/gifts/grant', { userId: pick.chosen.id, giftId: Number(gsel.value), message: msg.value || undefined, reason: reason.value }); toast(t('Подарок выдан')); load(); } catch (e) { errToast(e); return false; }
      } }, { label: t('Отмена'), kind: 'sec' }] });
  }
  function editGift(g) {
    const f = {
      name: h('input', { class: 'input', maxlength: 60, value: g?.name || '' }),
      description: h('textarea', { rows: 2, maxlength: 300, value: g?.description || '' }),
      art: h('input', { class: 'input', maxlength: 16, value: g?.art || '🎁' }),
      rarity: sel(RARITIES.map((r) => [r, rarityLabel(r)]), g?.rarity || 'common'),
      category: sel([['regular', categoryLabel('regular')], ['holiday', categoryLabel('holiday')], ['special', categoryLabel('special')]], g?.category || 'regular'),
      anim: sel(Object.entries(ANIM_LABELS()), g?.anim || 'pop'),
      price: h('input', { type: 'number', min: 0, class: 'input', value: g?.price ?? 0 }),
      stock: h('input', { type: 'number', min: 1, class: 'input', value: g?.stockLimit ?? '', placeholder: t('без ограничений') }),
      from: h('input', { type: 'datetime-local', class: 'input', value: toLocalInput(g?.availableFrom) }),
      until: h('input', { type: 'datetime-local', class: 'input', value: toLocalInput(g?.availableUntil) }),
      enabled: h('input', { type: 'checkbox', checked: g ? g.enabled : true }),
      adminOnly: h('input', { type: 'checkbox', checked: g?.adminOnly || false }),
      transferable: h('input', { type: 'checkbox', checked: g ? g.transferable : true }),
      reason: h('input', { class: 'input', maxlength: 300, placeholder: t('Причина изменения (для журнала)') }),
    };
    f.name.value = g?.name || ''; f.description.value = g?.description || '';
    const imgBox = h('div', { class: 'row' });
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr' });
    let cur = g;
    const drawImg = () => clear(imgBox).append(cur ? giftArt(cur, 'md') : h('span', { class: 'hint', text: t('Сначала сохраните подарок, затем добавьте изображение') }),
      cur ? h('button', { class: 'btn small sec', type: 'button', onclick: () => file.click() }, t('Загрузить картинку (до 512 КБ)')) : null,
      cur?.imageUrl ? h('button', { class: 'btn small ghost', type: 'button', onclick: async () => { try { const r = await A.del(`/admin/gifts/${cur.id}/image`); cur = r.gift; drawImg(); load(); } catch (e) { errToast(e); } } }, t('Убрать')) : null);
    file.addEventListener('change', async () => {
      const fl = file.files[0]; if (!fl) return;
      try { const r = await A.upload(`/admin/gifts/${cur.id}/image`, await fileToBytes(fl), 'PUT'); cur = r.gift; drawImg(); load(); toast(t('Изображение загружено')); } catch (e) { errToast(e); }
    });
    drawImg();
    const body = h('div', { class: 'stack' }, field(t('Название'), f.name), field(t('Описание'), f.description), field(t('Символ (эмодзи), если нет картинки'), f.art), imgBox, file,
      h('div', { class: 'row', style: 'flex-wrap:wrap' }, field(t('Редкость'), f.rarity), field(t('Категория'), f.category), field(t('Анимация получения'), f.anim)),
      h('div', { class: 'row', style: 'flex-wrap:wrap' }, field(t('Цена, GVC (0 — бесплатно)'), f.price), field(t('Тираж'), f.stock)),
      h('div', { class: 'row', style: 'flex-wrap:wrap' }, field(t('Продаётся с'), f.from), field(t('Продаётся до (праздничные)'), f.until)),
      h('label', { class: 'row' }, f.enabled, t('Включён')), h('label', { class: 'row' }, f.adminOnly, t('Только выдача администрацией')), h('label', { class: 'row' }, f.transferable, t('Можно передавать другим')), field(t('Причина'), f.reason));
    const payload = () => ({
      name: f.name.value, description: f.description.value, art: f.art.value, rarity: f.rarity.value, category: f.category.value, anim: f.anim.value, price: Number(f.price.value || 0),
      stockLimit: f.stock.value === '' ? null : Number(f.stock.value), availableFrom: fromLocalInput(f.from.value), availableUntil: fromLocalInput(f.until.value),
      enabled: f.enabled.checked, adminOnly: f.adminOnly.checked, transferable: f.transferable.checked, reason: f.reason.value || undefined,
    });
    modal({ title: g ? t('Изменить подарок') : t('Новый подарок'), body, wide: true, actions: [
      { label: t('Сохранить'), onClick: async () => { try { const r = g ? await A.put(`/admin/gifts/${g.id}`, payload()) : await A.post('/admin/gifts', payload()); cur = r.gift; toast(t('Сохранено')); load(); } catch (e) { errToast(e); return false; } } },
      ...(g && g.soldCount === 0 ? [{ label: t('Удалить'), kind: 'danger', onClick: async () => { if (!(await confirmBox(t('Удалить подарок?'), g.name, { danger: true }))) return false; try { await A.del(`/admin/gifts/${g.id}`); load(); } catch (e) { errToast(e); return false; } } }] : []),
      { label: t('Закрыть'), kind: 'sec' }] });
  }
  await load();
}
