// Социальные функции обновления: бот @Verification, чат с поддержкой, юзернеймы (с рынком), фон профиля/имени, ключ восстановления.
import { h, clear, icon, modal, toast, confirmBox, fmtDay, fmtClock, debounce } from './ui.js';
import { t, tr } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import { sfx } from './sounds.js';
import { nftArt, coverBg, vbadge, VERIFY_KINDS } from './nftart.js';
import { confirmFlow, openWalletHub } from './gvam.js';

const fmt = (n) => Number(n).toLocaleString();

// ================= Бот @Verification =================
// Бот серверный: его меню и ответы формирует сервер. Переписка с ботом НЕ шифруется сквозным шифрованием (её видит сервер) — об этом сказано в окне.
export async function openVerificationBot() {
  const feed = h('div', { class: 'botfeed' }), kb = h('div', { class: 'botkb' }), inputBox = h('div', { class: 'botinput' });
  const msg = h('input', { type: 'text', placeholder: t('Сообщение…'), maxlength: 100, 'aria-label': t('Сообщение боту') });
  const send = h('button', { class: 'btn small', type: 'button', text: t('Отправить') });
  const bubble = (text, me) => { const b = h('div', { class: `bmsg ${me ? 'me' : ''}`, text }); feed.append(b); feed.scrollTop = feed.scrollHeight; return b; };
  const body = h('div', { class: 'botwrap' },
    h('div', { class: 'botprofile' }, h('div', { class: 'botav' }, vbadge('team', 34)), h('div', null, h('b', { text: 'GVVOF Verification' }), h('div', { class: 'hint', text: '@Verification · ' + t('бот') }))),
    h('div', { class: 'notice', text: t('Это служебный бот GameVault. Его сообщения обрабатывает сервер и они не защищены сквозным шифрованием — не пишите сюда пароли и PIN.') }),
    feed, inputBox, kb, h('div', { class: 'row botcomposer' }, msg, send));
  const m = modal({ title: 'Verification', body, wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  bubble(t('Нажмите «Запустить» или напишите /start.'), false);
  async function act(action, payload = {}, userText) {
    if (userText) bubble(userText, true);
    try {
      const r = await A.post('/bot/verification', { action, ...payload });
      draw(r);
    } catch (e) { bubble(e.message, false).classList.add('err'); sfx.play('error'); }
  }
  function draw(r) {
    sfx.play('pop'); bubble(tr(r.text), false);
    clear(kb); clear(inputBox);
    for (const b of r.buttons || []) kb.append(h('button', { class: `btn small ${b.danger ? 'danger' : 'sec'}`, onclick: () => act(b.id, {}, tr(b.label)) }, tr(b.label)));
    if (r.input) {
      const ta = h('textarea', { rows: 4, maxlength: r.input.max, placeholder: t('Введите текст ({a}–{b} символов)', { a: r.input.min, b: r.input.max }), 'aria-label': t('Текст') });
      const ex = r.input.extra ? h('input', { type: 'text', placeholder: r.input.extra.placeholder, maxlength: 40, 'aria-label': r.input.extra.name }) : null;
      const go = h('button', { class: 'btn small', onclick: async () => { go.disabled = true; await act(r.input.submit, { [r.input.name]: ta.value, ...(ex ? { [r.input.extra.name]: ex.value } : {}) }, ta.value.slice(0, 80) + (ta.value.length > 80 ? '…' : '')); go.disabled = false; } }, tr(r.input.label));
      inputBox.append(ex, ta, go);
    }
    if (!kb.firstChild) kb.append(h('button', { class: 'btn small sec', onclick: () => act('start') }, t('← В меню')));
  }
  const first = h('button', { class: 'btn small', onclick: () => { first.remove(); act('start', {}, '/start'); } }, '▶ ' + t('Запустить'));
  kb.append(first);
  const sendTxt = () => { const v = msg.value.trim(); msg.value = ''; if (!v) return; if (/^\/start\b/i.test(v)) { first.remove(); act('start', {}, v); } else { bubble(v, true); bubble(t('Я понимаю только кнопки меню. Напишите /start.'), false); } };
  send.onclick = sendTxt; msg.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendTxt(); });
  return m;
}

// ================= Поддержка =================
export async function openSupport() {
  const pane = h('div', { class: 'stack' });
  const m = modal({ title: t('Поддержка GameVault'), wide: true, body: pane, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  const onSup = () => { if (document.body.contains(m.el)) (cur ? openThread(cur) : list()); };
  document.addEventListener('gvm-support', onSup);
  const oc = m.close; m.close = () => { document.removeEventListener('gvm-support', onSup); oc(); };
  let cur = null;
  async function list() {
    cur = null; clear(pane);
    let items; try { items = (await A.get('/support/threads')).items; } catch (e) { pane.append(h('div', { class: 'err', text: e.message })); return; }
    pane.append(h('div', { class: 'notice' }, icon('lock', 'ico'), ' ', t('Чат с поддержкой не защищён сквозным шифрованием: его видят сотрудники поддержки. Не присылайте пароли, PIN и ключи. Закрытые обращения удаляются по сроку хранения.')),
      h('button', { class: 'btn', onclick: newThread }, '+ ' + t('Новое обращение')));
    if (!items.length) pane.append(h('div', { class: 'empty', text: t('Обращений пока нет.') }));
    for (const x of items) pane.append(h('button', { class: 'hrow', style: 'width:100%;text-align:left;background:none;border:0;border-bottom:1px solid var(--line)', onclick: () => openThread(x.id) },
      h('div', { class: 'grow' }, h('div', { class: 'b', text: x.subject }), h('div', { class: 'hint', text: `${fmtDay(x.updatedAt)} ${fmtClock(x.updatedAt)}` })),
      h('span', { class: `chip ${x.status === 'open' ? (x.lastFrom === 'staff' ? 'new' : '') : ''}`, text: x.status === 'open' ? (x.lastFrom === 'staff' ? t('Есть ответ') : t('Открыто')) : t('Закрыто') })));
  }
  function newThread() {
    const subj = h('input', { maxlength: 80, placeholder: t('Тема'), 'aria-label': t('Тема') }), text = h('textarea', { rows: 5, maxlength: 2000, placeholder: t('Опишите проблему'), 'aria-label': t('Сообщение') });
    clear(pane).append(h('h3', { text: t('Новое обращение') }), h('label', { class: 'field' }, h('span', { text: t('Тема') }), subj), h('label', { class: 'field' }, h('span', { text: t('Сообщение') }), text),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const r = await A.post('/support/threads', { subject: subj.value, body: text.value }); sfx.play('ok'); openThread(r.id); } catch (er) { toast(er.message, { error: true }); b.disabled = false; } } }, t('Отправить')), h('button', { class: 'btn sec', onclick: list }, t('Назад'))));
  }
  async function openThread(id) {
    cur = id;
    let r; try { r = await A.get(`/support/threads/${id}`); } catch (e) { toast(e.message, { error: true }); return list(); }
    const feed = h('div', { class: 'botfeed' }, r.messages.map((x) => h('div', { class: `bmsg ${x.kind === 'user' ? 'me' : ''}` }, x.kind !== 'user' ? h('div', { class: 'hint', text: `${t('Поддержка')}${x.sender ? ' · ' + x.sender : ''}` }) : null, x.body, h('div', { class: 'hint', text: `${fmtDay(x.at)} ${fmtClock(x.at)}` }))));
    const ta = h('textarea', { rows: 2, maxlength: 2000, placeholder: t('Ваше сообщение'), 'aria-label': t('Ваше сообщение') });
    const open = r.thread.status === 'open';
    clear(pane).append(h('div', { class: 'row', style: 'justify-content:space-between' }, h('button', { class: 'btn small sec', onclick: list }, '← ' + t('Назад')), open ? h('button', { class: 'btn small sec', onclick: async () => { try { await A.post(`/support/threads/${id}/close`); list(); } catch (e) { toast(e.message, { error: true }); } } }, t('Закрыть обращение')) : null),
      h('h3', { text: r.thread.subject }), feed,
      open ? h('div', { class: 'stack' }, ta, h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await A.post(`/support/threads/${id}/messages`, { body: ta.value }); sfx.play('pop'); openThread(id); } catch (er) { toast(er.message, { error: true }); b.disabled = false; } } }, t('Отправить'))) : h('div', { class: 'hint', text: t('Обращение закрыто. Если вопрос остался — создайте новое.') }));
    feed.scrollTop = feed.scrollHeight;
  }
  await list();
  return m;
}

// ================= Юзернеймы =================
const TIER = () => ({ legendary: t('легендарное'), epic: t('эпическое'), rare: t('редкое'), common: t('обычное') });
export async function openUsernames() {
  const pane = h('div', { class: 'stack' });
  const m = modal({ title: t('Юзернеймы'), wide: true, body: pane, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  const bar = h('div', { class: 'tabs' }); let tab = 'mine';
  const show = (k) => { tab = k; clear(bar).append(...[['mine', t('Мой юзернейм')], ['market', t('Рынок юзернеймов')]].map(([id, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === id), onclick: () => show(id) }, l))); clear(pane).append(bar); (k === 'mine' ? mine : market)().catch((e) => pane.append(h('div', { class: 'err', text: e.message }))); };
  async function mine() {
    const me = await A.get('/username/mine');
    const inp = h('input', { maxlength: 32, placeholder: t('новый_юзернейм'), autocomplete: 'off', 'aria-label': t('Новый юзернейм') }), res = h('div', { class: 'hint' }), go = h('button', { class: 'btn', disabled: true }, t('Сменить')), buy = h('button', { class: 'btn', hidden: true });
    let chk = null;
    const check = debounce(async () => {
      chk = null; go.disabled = true; buy.hidden = true; const n = inp.value.trim().replace(/^@/, ''); res.textContent = ''; res.className = 'hint'; if (n.length < 3) return;
      try {
        chk = await A.get(`/username/check?name=${encodeURIComponent(n)}`);
        if (!chk.available) { res.textContent = chk.reason === 'own' ? t('Это ваше имя.') : chk.reason === 'held' ? t('Имя недавно освободилось и временно удерживается.') : chk.listing ? t('Имя занято, но продаётся на рынке за {n} GVAM.', { n: fmt(chk.listing.price) }) : t('Имя занято.'); res.className = 'err'; if (chk.listing) { buy.hidden = false; buy.textContent = t('Купить за {n} GVAM', { n: fmt(chk.listing.price) }); } return; }
        res.className = 'ok'; res.textContent = t('Свободно ✓ · {tier}', { tier: TIER()[chk.tier] });
        if (chk.claimPrice > 0) { buy.hidden = false; buy.textContent = t('Занять за {n} GVAM', { n: fmt(chk.claimPrice) }); } else go.disabled = false;
      } catch (e) { res.textContent = e.message; res.className = 'err'; }
    }, 300);
    inp.addEventListener('input', check);
    go.onclick = async () => { go.disabled = true; try { const r = await A.post('/username/change', { username: inp.value.trim().replace(/^@/, '') }); sfx.play('ok'); toast(t('Юзернейм изменён: @{n}', { n: r.username })); S.me.username = r.username; emit('convs'); show('mine'); } catch (e) { toast(e.message, { error: true }); go.disabled = false; } };
    buy.onclick = () => { const n = inp.value.trim().replace(/^@/, ''); if (chk?.listing) confirmFlow('username_buy', { listingId: chk.listing.id }, { onDone: () => { S.me.username = n; show('mine'); } }); else confirmFlow('username_buy', { claim: n }, { onDone: () => { S.me.username = n; show('mine'); } }); };
    pane.append(h('div', { class: 'namecard' }, h('div', { class: 'hint', text: t('Сейчас') }), h('div', { class: 'bignum', text: '@' + me.username }), h('span', { class: `chip tier-${me.tier}`, text: TIER()[me.tier] })),
      h('div', { class: 'notice', text: t('Короткие имена ценятся выше: 5 букв и больше — бесплатно (смена раз в 24 часа), 4 буквы — {a} GVAM, 3 буквы — {b} GVAM. Освободившееся имя 7 дней никто не может занять. Любое имя можно продать на рынке.', { a: me.tiers.find((x) => x.tier === 'epic')?.claimPrice ?? 150, b: me.tiers.find((x) => x.tier === 'legendary')?.claimPrice ?? 500 }) }),
      h('label', { class: 'field' }, h('span', { text: t('Новый юзернейм') }), inp), res, h('div', { class: 'row' }, go, buy),
      me.listing ? h('div', { class: 'notice' }, t('Ваше имя выставлено на продажу за {n} GVAM.', { n: fmt(me.listing.price) }), ' ', h('button', { class: 'btn small sec', onclick: async () => { try { await A.post('/username/cancel', { listingId: me.listing.id }); show('mine'); } catch (e) { toast(e.message, { error: true }); } } }, t('Снять'))) :
        h('button', { class: 'btn sec', onclick: () => { const p = h('input', { type: 'number', min: 1, step: 1, placeholder: t('Цена в GVAM') }); modal({ title: t('Продать @{n}', { n: me.username }), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('После продажи вы получите автоматическое имя вида user123 и сможете выбрать новое. Комиссию и итог увидите на следующем шаге.') }), p), actions: [{ label: t('Далее'), onClick: () => { const n = Number(p.value); if (!Number.isInteger(n) || n < 1) { toast(t('Введите целую цену'), { error: true }); return false; } confirmFlow('username_list', { price: n }, { onDone: () => show('mine') }); } }, { label: t('Отмена'), kind: 'sec' }] }); } }, t('Выставить моё имя на продажу')));
  }
  async function market() {
    const q = h('input', { type: 'search', placeholder: t('Поиск имён'), 'aria-label': t('Поиск имён') }), sort = h('select', null, [['price_asc', t('Дешевле')], ['price_desc', t('Дороже')], ['new', t('Новые')]].map(([v, l]) => h('option', { value: v, text: l }))), list = h('div', { class: 'stack' });
    const load = async () => {
      clear(list); const r = await A.get(`/username/market?q=${encodeURIComponent(q.value.trim())}&sort=${sort.value}`);
      if (!r.items.length) list.append(h('div', { class: 'empty', text: t('Объявлений пока нет.') }));
      for (const l of r.items) list.append(h('div', { class: 'hrow' }, h('div', { class: 'grow' }, h('b', { text: '@' + l.username }), ' ', h('span', { class: `chip tier-${l.tier}`, text: TIER()[l.tier] })), h('b', { text: `${fmt(l.price)} GVAM` }),
        l.sellerId === S.me.id ? h('button', { class: 'btn small sec', onclick: async () => { try { await A.post('/username/cancel', { listingId: l.id }); load(); } catch (e) { toast(e.message, { error: true }); } } }, t('Снять')) : h('button', { class: 'btn small', onclick: () => confirmFlow('username_buy', { listingId: l.id }, { onDone: () => load() }) }, t('Купить'))));
    };
    q.oninput = debounce(load, 300); sort.onchange = load;
    pane.append(h('div', { class: 'row' }, q, sort), list); await load();
  }
  show('mine');
  return m;
}

// ================= Фон профиля / имени =================
export async function openCoverPicker(preNft) {
  const cur = S.me.cover || {};
  let kind = preNft ? 'nft' : 'nft', target = 'profile', ref = preNft?.id || null, color = '#2a7cff', color2 = '#7c3aed', pattern = true;
  const prev = h('div', { class: 'coverprev' }), list = h('div', { class: 'nftgrid sm' }), bar = h('div', { class: 'seg' }), tg = h('div', { class: 'seg small' });
  const nfts = (await A.get('/nft/mine').catch(() => ({ items: [] }))).items;
  const gifts = (await A.get('/gifts/mine').catch(() => ({ items: [] }))).items;
  const draw = () => {
    clear(bar).append(...[['nft', 'NFT'], ['gift', t('Подарок')], ['color', t('Цвет')]].map(([k, l]) => h('button', { class: kind === k ? 'on' : '', onclick: () => { kind = k; ref = null; draw(); } }, l)));
    clear(tg).append(...[['profile', t('Шапка профиля')], ['name', t('Имя')]].map(([k, l]) => h('button', { class: target === k ? 'on' : '', onclick: () => { target = k; draw(); } }, l)));
    clear(list);
    if (kind === 'nft') { if (!nfts.length) list.append(h('div', { class: 'empty', text: t('У вас нет NFT') })); for (const it of nfts) list.append(h('button', { class: `nftcard ${ref === it.id ? 'sel' : ''}`, onclick: () => { ref = it.id; draw(); } }, nftArt(it, { size: 'sm', animate: false }), h('div', { class: 'nc-name', text: `#${it.number}` }))); }
    if (kind === 'gift') { if (!gifts.length) list.append(h('div', { class: 'empty', text: t('У вас нет подарков') })); for (const g of gifts) list.append(h('button', { class: `nftcard ${ref === g.id ? 'sel' : ''}`, onclick: () => { ref = g.id; draw(); } }, h('div', { class: 'gbox', style: 'font-size:32px;text-align:center', text: g.art || '🎁' }), h('div', { class: 'nc-name', text: g.name }))); }
    if (kind === 'color') { const a = h('input', { type: 'color', value: color }), b = h('input', { type: 'color', value: color2 }); a.oninput = () => { color = a.value; paintPrev(); }; b.oninput = () => { color2 = b.value; paintPrev(); }; list.append(h('div', { class: 'row', style: 'grid-column:1/-1' }, a, b)); }
    paintPrev();
  };
  const sel = () => (kind === 'nft' ? nfts.find((x) => x.id === ref) : kind === 'gift' ? gifts.find((x) => x.id === ref) : null);
  function paintPrev() {
    const o = sel(); let c = null;
    if (kind === 'color') c = { kind, color, color2 }; else if (kind === 'nft' && o) c = { kind, bg: o.attrs.bg }; else if (kind === 'gift' && o) c = { kind };
    prev.style.background = c ? coverBg(c) : 'var(--bg3)';
    prev.textContent = c ? `${S.me.displayName}` : t('Выберите, что поставить');
  }
  const pat = h('input', { type: 'checkbox', checked: true, 'aria-label': t('Узор') }); pat.onchange = () => { pattern = pat.checked; };
  const m = modal({ title: t('Фон профиля и имени'), wide: true, body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Поставьте NFT или подарок фоном своего профиля или цветом имени. Оформление видят все, но только пока предмет принадлежит вам.') }), bar, tg, prev, list, h('label', { class: 'row' }, pat, t('Узор из символов вокруг аватара'))), actions: [
    { label: t('Применить'), onClick: async () => { try { const r = await A.put('/me/cover', kind === 'color' ? { kind, target, color, color2, pattern } : { kind, target, ref, pattern }); S.me.cover = r.cover; sfx.play('ok'); toast(t('Готово')); emit('convs'); } catch (e) { toast(e.message, { error: true }); return false; } } },
    { label: t('Убрать'), kind: 'sec', onClick: async () => { try { const r = await A.put('/me/cover', { kind: 'none', target }); S.me.cover = r.cover; toast(t('Оформление убрано')); } catch (e) { toast(e.message, { error: true }); return false; } } },
    { label: t('Закрыть'), kind: 'sec' }] });
  draw(); return m;
}

// ================= Ключ восстановления (замена сброса по e-mail) =================
export function openRecoveryKey() {
  A.get('/account/recovery-key').then((st) => {
    const pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': t('Пароль') }), err = h('div', { class: 'err formerr' });
    modal({ title: t('Ключ восстановления доступа'), body: h('div', { class: 'stack' },
      h('p', { text: t('Писем со ссылками мы пока не рассылаем, поэтому пароль восстанавливается по ключу. Ключ показывается один раз — сохраните его в надёжном месте. Сервер хранит только его хеш.') }),
      st.set ? h('div', { class: 'notice', text: t('Ключ уже создан {d}. Новый ключ заменит старый.', { d: fmtDay(st.createdAt) }) }) : null,
      h('label', { class: 'field' }, h('span', { text: t('Подтвердите паролем') }), pw), err),
    actions: [{ label: st.set ? t('Создать новый ключ') : t('Создать ключ'), stay: true, onClick: async (close) => {
      try {
        const r = await A.post('/account/recovery-key', { password: pw.value }); close(); sfx.play('ok');
        const k = h('div', { class: 'safety mono', style: 'font-size:1.2em;user-select:all', text: r.key });
        modal({ title: t('Ваш ключ восстановления'), body: h('div', { class: 'stack' }, k, h('div', { class: 'notice warn', text: t('Запишите его сейчас: повторно показать ключ нельзя. Не передавайте его никому, даже сотрудникам GameVault.') }), h('button', { class: 'btn sec', onclick: () => navigator.clipboard?.writeText(r.key).then(() => toast(t('Скопировано'))).catch(() => {}) }, t('Копировать'))), actions: [{ label: t('Я сохранил ключ') }] });
      } catch (e) { err.textContent = e.message; return false; }
    } }, { label: t('Отмена'), kind: 'sec' }] });
  }).catch((e) => toast(e.message, { error: true }));
}

export { openWalletHub };
