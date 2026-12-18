// GameVault Wallet: GVC и GVAM, биржа, рынок NFT, подтверждение операций по PIN, безопасность.
// Баланс, курс, комиссия и итоговая сумма всегда считает сервер; здесь только показ и ввод.
import { h, clear, icon, modal, toast, confirmBox, fmtDay, fmtClock, debounce } from './ui.js';
import { t, tr } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { sfx } from './sounds.js';
import { nftArt, rarityChip, rarityLabel, RARITY } from './nftart.js';
import { openWallet, txKindLabel } from './wallet.js';

const fmt = (n, d = 0) => Number(n).toLocaleString(undefined, { maximumFractionDigits: d });
const GKIND = () => ({
  exchange_buy: t('Покупка GVAM'), exchange_sell: t('Продажа GVAM'), nft_buy: t('Покупка NFT'), nft_sale: t('Продажа NFT'), nft_fee: t('Комиссия рынка'),
  username_claim: t('Получение юзернейма'), username_buy: t('Покупка юзернейма'), username_sale: t('Продажа юзернейма'), admin_credit: t('Начисление администрацией'), admin_debit: t('Списание администрацией'), welcome: t('Приветственный бонус'),
});
const gkind = (k) => GKIND()[k] || txKindLabel(k);

// ---------- график курса ----------
export function rateChart(points, { height = 150 } = {}) {
  const W = 320, H = height, pad = 6;
  const wrap = h('div', { class: 'chartbox' });
  if (!points || points.length < 2) { wrap.append(h('div', { class: 'empty', text: t('Пока мало данных для графика') })); return wrap; }
  const rs = points.map((p) => p.r), mn = Math.min(...rs), mx = Math.max(...rs), span = mx - mn || mn * 0.02 || 1;
  const xs = (i) => pad + (i / (points.length - 1)) * (W - pad * 2), ys = (v) => H - pad - ((v - mn) / span) * (H - pad * 2);
  const up = rs[rs.length - 1] >= rs[0];
  const col = up ? 'var(--ok)' : 'var(--danger)';
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${xs(i).toFixed(1)} ${ys(p.r).toFixed(1)}`).join('');
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'chart'); svg.setAttribute('preserveAspectRatio', 'none');
  svg.innerHTML = ''; // пусто; элементы создаём через DOM
  const mk = (tag, at) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) e.setAttribute(k, v); svg.append(e); return e; };
  const gid = `cg${Math.random().toString(36).slice(2, 7)}`;
  const defs = mk('defs', {}); const lg = document.createElementNS(NS, 'linearGradient'); lg.setAttribute('id', gid); lg.setAttribute('x1', 0); lg.setAttribute('y1', 0); lg.setAttribute('x2', 0); lg.setAttribute('y2', 1);
  for (const [o, op] of [[0, 0.35], [1, 0]]) { const st = document.createElementNS(NS, 'stop'); st.setAttribute('offset', o); st.setAttribute('stop-color', up ? '#2fa84f' : '#e5484d'); st.setAttribute('stop-opacity', op); lg.append(st); }
  defs.append(lg);
  mk('path', { d: `${line}L${xs(points.length - 1)} ${H}L${xs(0)} ${H}z`, fill: `url(#${gid})` });
  mk('path', { d: line, fill: 'none', stroke: col, 'stroke-width': 2, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke', class: 'chart-line' });
  const dot = mk('circle', { r: 4, fill: col, cx: xs(points.length - 1), cy: ys(rs[rs.length - 1]), class: 'chart-dot' });
  const tip = h('div', { class: 'charttip', hidden: true });
  wrap.append(svg, tip, h('div', { class: 'chartaxis' }, h('span', { text: fmt(mx, 2) }), h('span', { text: fmt(mn, 2) })));
  const move = (e) => {
    const r = svg.getBoundingClientRect(); const k = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const i = Math.round(k * (points.length - 1)); const p = points[i];
    dot.setAttribute('cx', xs(i)); dot.setAttribute('cy', ys(p.r));
    tip.hidden = false; tip.textContent = `${fmt(p.r, 4)} GVC · ${new Date(p.t).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
    tip.style.left = `${Math.min(Math.max(k * 100, 22), 78)}%`;
  };
  svg.addEventListener('pointermove', move); svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', () => { tip.hidden = true; });
  return wrap;
}

// ---------- подтверждение операций (PIN) ----------
function pinInput(label) {
  const inp = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, pattern: '[0-9]*', class: 'pin', placeholder: '••••••', 'aria-label': label || t('PIN-код кошелька') });
  inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 6); });
  return inp;
}

/** Двухшаговая операция: сервер сам считает сумму и получателя (prepare), пользователь видит итог и вводит PIN (execute). */
export async function confirmFlow(op, params, { onDone } = {}) {
  let prep;
  try { prep = await A.post('/wallet/confirm', { op, params }); }
  catch (e) {
    if (e.code === 'pin_required') { toast(t('Сначала задайте PIN кошелька.'), { error: true }); openPinSetup(() => confirmFlow(op, params, { onDone })); return; }
    toast(e.message, { error: true }); return;
  }
  const { summary } = prep;
  const pin = pinInput(), err = h('div', { class: 'err formerr', role: 'alert' });
  const left = h('span', { class: 'hint' });
  const exp = Date.parse(prep.expiresAt);
  const tick = setInterval(() => { const s = Math.max(0, Math.round((exp - Date.now()) / 1000)); left.textContent = t('Подтвердите в течение {n} с', { n: s }); if (!s) { clearInterval(tick); err.textContent = t('Время подтверждения истекло.'); } }, 500);
  const body = h('div', { class: 'stack confirm' },
    h('div', { class: 'cf-title' }, icon('lock', 'ico'), ' ', tr(summary.title)),
    h('div', { class: 'cf-lines' }, summary.lines.map(([k, v]) => h('div', { class: 'cf-line' }, h('span', { class: 'hint', text: tr(k) }), h('b', { text: tr(String(v)) })))),
    summary.recipient ? h('div', { class: 'cf-line' }, h('span', { class: 'hint', text: t('Получатель') }), h('b', { text: summary.recipient })) : null,
    h('div', { class: 'cf-total' }, h('span', { text: t('Итого') }), h('b', { text: tr(String(summary.total)) })),
    summary.irreversible ? h('div', { class: 'notice warn', text: t('Операция необратима: после подтверждения отменить её нельзя.') }) : null,
    prep.delayUntil ? h('div', { class: 'notice', text: t('После смены PIN крупные операции задерживаются до {d}.', { d: `${fmtDay(prep.delayUntil)} ${fmtClock(prep.delayUntil)}` }) }) : null,
    h('label', { class: 'field' }, h('span', { text: t('Введите PIN кошелька') }), pin), err, left);
  const done = { v: false };
  const m = modal({ title: t('Подтверждение операции'), body, onClose: () => { clearInterval(tick); if (!done.v) A.post(`/wallet/confirm/${prep.id}/cancel`).catch(() => {}); }, actions: [
    { label: t('Подтвердить'), stay: true, onClick: async () => {
      err.textContent = '';
      try {
        const r = await A.post(`/wallet/confirm/${prep.id}/execute`, { pin: pin.value });
        done.v = true; clearInterval(tick); sfx.play(op === 'exchange' ? 'coin' : 'nftdeal'); toast(t('Операция выполнена')); emit('wallet'); document.dispatchEvent(new Event('gvm-wallet'));
        m.close(); onDone?.(r.result);
      } catch (e) {
        sfx.play('error'); pin.value = '';
        if (e.code === 'rate_changed') { done.v = true; m.close(); toast(e.message, { error: true }); confirmFlow(op, params, { onDone }); return false; }
        if (e.code === 'pin_required') { m.close(); openPinSetup(); return false; }
        err.textContent = e.message; return false;
      }
    } },
    { label: t('Отмена'), kind: 'sec' },
  ] });
  pin.focus();
}

// ---------- PIN: создание / смена / сброс ----------
export function openPinSetup(done) {
  A.get('/wallet/security').then((sec) => {
    const old = sec.pinSet ? pinInput(t('Текущий PIN')) : null, a = pinInput(t('Новый PIN')), b = pinInput(t('Повторите PIN')), err = h('div', { class: 'err formerr' });
    modal({ title: sec.pinSet ? t('Смена PIN-кода') : t('Создание PIN-кода кошелька'), body: h('div', { class: 'stack' },
      h('p', { class: 'hint', text: t('PIN — 6 цифр. Он нужен для обмена, покупок и продаж. Мы храним только его защищённый хеш с солью; PIN нельзя восстановить, но можно сбросить по паролю аккаунта.') }),
      old ? h('label', { class: 'field' }, h('span', { text: t('Текущий PIN') }), old) : null,
      h('label', { class: 'field' }, h('span', { text: t('Новый PIN') }), a), h('label', { class: 'field' }, h('span', { text: t('Повторите PIN') }), b), err),
    actions: [{ label: t('Сохранить PIN'), stay: true, onClick: async (close) => {
      try { await A.post('/wallet/pin', { pin: a.value, pin2: b.value, oldPin: old?.value }); sfx.play('ok'); toast(t('PIN сохранён')); close(); done?.(); }
      catch (e) { err.textContent = e.message; return false; }
    } }, { label: t('Отмена'), kind: 'sec' }] });
  }).catch((e) => toast(e.message, { error: true }));
}
function openPinReset(done) {
  const pw = h('input', { type: 'password', autocomplete: 'current-password' }), err = h('div', { class: 'err formerr' });
  modal({ title: t('Сброс PIN по паролю'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Введите пароль аккаунта. PIN будет удалён, ожидающие операции отменены. Затем создайте новый PIN.') }), h('label', { class: 'field' }, h('span', { text: t('Пароль') }), pw), err),
    actions: [{ label: t('Сбросить PIN'), stay: true, kind: 'danger', onClick: async (close) => { try { await A.post('/wallet/pin/reset', { password: pw.value }); toast(t('PIN сброшен. Задайте новый.')); close(); done?.(); } catch (e) { err.textContent = e.message; return false; } } }, { label: t('Отмена'), kind: 'sec' }] });
}

// ---------- главный экран ----------
export async function openWalletHub(startTab = 'wallet') {
  let w;
  try { w = await A.get('/gvam/wallet'); } catch (e) { toast(e.message, { error: true }); return; }
  let tab = startTab, cur = 'gvam', locked = false, idleT = null;
  const bar = h('div', { class: 'tabs', role: 'tablist' }), pane = h('div', { class: 'stack', style: 'min-height:320px' });
  const lockEl = h('div', { class: 'lockscreen', hidden: true });
  const body = h('div', { class: 'hubbody' }, bar, pane, lockEl);
  const m = modal({ title: 'GameVault Wallet', wide: true, body, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  m.el.classList.add('hub');
  const defs = () => [['wallet', t('Кошелёк')], ['exchange', t('Обмен GVAM')], ['market', t('Рынок NFT')], ['mine', t('Мои NFT')], ['security', t('Безопасность')]];
  const show = (k) => { tab = k; clear(bar).append(...defs().map(([id, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === id), onclick: () => show(id) }, l))); clear(pane); VIEWS[k]().catch((e) => pane.append(h('div', { class: 'err', text: e.message }))); };
  const refreshTop = async () => { w = await A.get('/gvam/wallet'); };
  const reload = async () => { await refreshTop(); show(tab); };
  const onW = () => { if (!locked) refreshTop().then(() => { if (tab === 'wallet') show('wallet'); }).catch(() => {}); };
  document.addEventListener('gvm-wallet', onW);
  const origClose = m.close; m.close = () => { document.removeEventListener('gvm-wallet', onW); clearTimeout(idleT); origClose(); };

  // автоблокировка: после простоя закрываем содержимое и просим PIN (проверяется сервером)
  const arm = () => { clearTimeout(idleT); if (w.security.pinSet && w.security.autoLockMin > 0 && !locked) idleT = setTimeout(lock, w.security.autoLockMin * 60_000); };
  for (const ev of ['pointerdown', 'keydown', 'wheel']) m.el.addEventListener(ev, arm, { passive: true });
  function lock() {
    locked = true; sfx.play('lock'); clear(lockEl); lockEl.hidden = false;
    const p = pinInput(), er = h('div', { class: 'err formerr' });
    const go = async () => { try { await A.post('/wallet/unlock', { pin: p.value }); locked = false; lockEl.hidden = true; await refreshTop(); show(tab); arm(); sfx.play('ok'); } catch (e) { er.textContent = e.message; p.value = ''; sfx.play('error'); } };
    p.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    lockEl.append(h('div', { class: 'stack', style: 'max-width:280px;margin:auto;text-align:center' }, icon('lock', 'ico xl'), h('h3', { text: t('Кошелёк заблокирован') }), h('p', { class: 'hint', text: t('Из-за бездействия. Введите PIN, чтобы продолжить.') }), p, er, h('button', { class: 'btn', onclick: go, text: t('Разблокировать') })));
    p.focus();
  }

  const hidden = () => w.security.hideBalance;
  const amt = (n) => (hidden() ? '••••' : fmt(n));

  const VIEWS = {
    async wallet() {
      const sw = h('div', { class: 'seg' }, ['gvam', 'gvc'].map((k) => h('button', { class: cur === k ? 'on' : '', onclick: () => { cur = k; show('wallet'); } }, k === 'gvam' ? 'GVAM' : 'GVC')));
      const up = w.rate.change >= 0;
      const card = h('div', { class: `assetcard ${cur}` },
        h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' }, h('span', { class: 'hint', text: cur === 'gvam' ? t('Баланс GVAM') : t('Баланс GVC (обычные коины)') }),
          h('div', { class: 'row', style: 'gap:6px' },
            h('button', { class: 'iconchip', title: t('Скрыть баланс'), 'aria-label': t('Скрыть баланс'), onclick: async () => { try { w.security = await A.put('/wallet/prefs', { hideBalance: !hidden() }).then((r) => r.security || r); } catch (e) { toast(e.message, { error: true }); } await refreshTop(); show('wallet'); } }, hidden() ? '👁' : '🙈'),
            h('button', { class: 'iconchip', title: t('Скопировать ID'), 'aria-label': t('Скопировать мой ID'), onclick: async () => { try { await navigator.clipboard.writeText(String(S.me.id)); toast(t('ID скопирован')); } catch { toast(`ID: ${S.me.id}`); } } }, '#' + S.me.id))),
        h('div', { class: 'bignum' }, amt(cur === 'gvam' ? w.gvam : w.gvc), ' ', h('span', { class: 'hint', text: cur === 'gvam' ? 'GVAM' : 'GVC' })),
        h('div', { class: 'hint' }, cur === 'gvam' ? `1 GVAM = ${fmt(w.rate.value, 4)} GVC · ` : `≈ ${hidden() ? '••' : fmt(w.gvc / (w.rate.value || 1), 2)} GVAM · `, h('span', { class: up ? 'ok' : 'bad', text: `${up ? '▲' : '▼'} ${fmt(Math.abs(w.rate.changePct), 2)}%` })));
      const acts = h('div', { class: 'row', style: 'flex-wrap:wrap' },
        h('button', { class: 'btn', onclick: () => show('exchange') }, '⇄ ', t('Обмен')),
        h('button', { class: 'btn sec', onclick: () => show('market') }, t('Рынок NFT')),
        h('button', { class: 'btn sec', onclick: () => { m.close(); openWallet(); } }, t('Подарки, бонус и переводы GVC')));
      const list = h('div', { class: 'stack' }), q = h('input', { type: 'search', placeholder: t('Поиск по операциям'), 'aria-label': t('Поиск по операциям') });
      const kinds = cur === 'gvam' ? [['', t('Все операции')], ['exchange_buy', t('Покупка GVAM')], ['exchange_sell', t('Продажа GVAM')], ['nft_buy', t('Покупка NFT')], ['nft_sale', t('Продажа NFT')], ['nft_fee', t('Комиссии')]] : [['', t('Все операции')], ['bonus', t('Бонус')], ['purchase', t('Подарки')], ['transfer_in', t('Входящие')], ['transfer_out', t('Исходящие')], ['exchange_buy', t('Обмен')]];
      const kind = h('select', { 'aria-label': t('Тип операции') }, kinds.map(([v, l]) => h('option', { value: v, text: l })));
      const more = h('button', { class: 'btn sec small', hidden: true, text: t('Показать ещё') });
      let next = null;
      const load = async (reset) => {
        if (reset) { next = null; clear(list); }
        const base = cur === 'gvam' ? '/gvam/transactions' : '/wallet/transactions';
        const r = await A.get(`${base}?limit=20${next ? `&before=${encodeURIComponent(next)}` : ''}${kind.value ? `&kind=${kind.value}` : ''}${q.value.trim() ? `&q=${encodeURIComponent(q.value.trim())}` : ''}`);
        if (!r.items.length && !list.firstChild) list.append(h('div', { class: 'empty', text: t('Операций пока нет') }));
        for (const x of r.items) list.append(txRow(x, cur));
        next = cur === 'gvam' ? r.next : r.next; more.hidden = !next;
      };
      q.addEventListener('input', debounce(() => load(true).catch(() => {}), 300)); kind.addEventListener('change', () => load(true).catch(() => {})); more.onclick = () => load(false).catch(() => {});
      pane.append(sw, card, acts, h('div', { class: 'notice', text: t('GVAM — внутренняя виртуальная единица GameVault для NFT и рынка. Это не деньги и не криптовалюта: вывода и платежей нет, прибыль не гарантируется.') }),
        h('h3', { text: t('История') }), h('div', { class: 'row' }, q, kind), list, more);
      await load(true);
    },

    async exchange() {
      let range = '24h', info = null, dir = 'buy', quote = null;
      const chartEl = h('div'), stats = h('div', { class: 'chartstats' }), rb = h('div', { class: 'seg small' });
      const amount = h('input', { type: 'number', min: 1, step: 1, inputmode: 'numeric', placeholder: t('Сколько GVAM'), 'aria-label': t('Количество GVAM') });
      const qbox = h('div', { class: 'quote' }), go = h('button', { class: 'btn block', disabled: true }, t('Продолжить'));
      const seg = h('div', { class: 'seg' });
      async function loadRate() {
        info = await A.get(`/gvam/rate?range=${range}`);
        const up = info.change >= 0;
        clear(chartEl).append(rateChart(info.points));
        clear(stats).append(
          h('div', null, h('div', { class: 'hint', text: t('Курс') }), h('b', { text: `${fmt(info.rate, 4)} GVC` })),
          h('div', null, h('div', { class: 'hint', text: t('Изменение') }), h('b', { class: up ? 'ok' : 'bad', text: `${up ? '+' : ''}${fmt(info.change, 4)} (${up ? '+' : ''}${fmt(info.changePct, 2)}%)` })),
          h('div', null, h('div', { class: 'hint', text: t('Макс / мин') }), h('b', { text: `${fmt(info.max, 3)} / ${fmt(info.min, 3)}` })),
          h('div', null, h('div', { class: 'hint', text: t('Объём обменов') }), h('b', { text: `${fmt(info.volume)} GVAM · ${info.trades}` })),
          h('div', null, h('div', { class: 'hint', text: t('Покупают / продают') }), h('b', { text: `${info.buyers} / ${info.sellers}` })));
      }
      const drawRange = () => clear(rb).append(...[['1h', t('1 ч')], ['24h', t('24 ч')], ['7d', t('7 дн')], ['30d', t('30 дн')], ['all', t('Всё время')]].map(([k, l]) => h('button', { class: range === k ? 'on' : '', onclick: () => { range = k; drawRange(); loadRate().catch(() => {}); } }, l)));
      const drawSeg = () => clear(seg).append(h('button', { class: dir === 'buy' ? 'on' : '', onclick: () => { dir = 'buy'; drawSeg(); upd(); } }, t('Купить GVAM за GVC')), h('button', { class: dir === 'sell' ? 'on' : '', onclick: () => { dir = 'sell'; drawSeg(); upd(); } }, t('Продать GVAM за GVC')));
      const upd = debounce(async () => {
        quote = null; go.disabled = true; clear(qbox);
        const n = Number(amount.value); if (!Number.isInteger(n) || n < 1) return;
        try {
          quote = await A.get(`/gvam/quote?dir=${dir}&amount=${n}`);
          qbox.append(
            h('div', { class: 'cf-line' }, h('span', { class: 'hint', text: t('Курс сейчас') }), h('b', { text: `1 GVAM = ${fmt(quote.rate, 4)} GVC` })),
            h('div', { class: 'cf-line' }, h('span', { class: 'hint', text: t('Сумма по курсу') }), h('b', { text: `${fmt(quote.gross)} GVC` })),
            h('div', { class: 'cf-line' }, h('span', { class: 'hint', text: t('Комиссия') }), h('b', { text: `${fmt(quote.fee)} GVC (${quote.feeBp / 100}%)` })),
            h('div', { class: 'cf-total' }, h('span', { text: dir === 'buy' ? t('К оплате') : t('Вы получите') }), h('b', { text: `${fmt(quote.total)} GVC` })));
          go.disabled = false;
        } catch (e) { qbox.append(h('div', { class: 'err', text: e.message })); }
      }, 250);
      amount.addEventListener('input', upd);
      go.onclick = () => confirmFlow('exchange', { dir, gvam: Number(amount.value) }, { onDone: () => reload() });
      drawRange(); drawSeg();
      pane.append(h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' }, h('h3', { text: t('Курс GVAM') }), rb), chartEl, stats,
        h('div', { class: 'notice', text: t('Курс считается по прозрачной модели из спроса и предложения (обмены и сделки на рынке NFT) и пересчитывается примерно раз в минуту. Это внутренняя единица, а не инвестиция: рост не гарантирован.') }),
        w.exchange.enabled ? h('div', { class: 'stack' }, seg, h('label', { class: 'field' }, h('span', { text: t('Количество GVAM') }), amount), qbox, go,
          h('div', { class: 'hint', text: t('Курс фиксируется в момент подтверждения; если он заметно изменится, вы увидите новые условия. Лимит в сутки: {n} GVAM.', { n: fmt(w.exchange.dailyMax) }) })) : h('div', { class: 'notice warn', text: t('Обмен сейчас отключён администрацией.') }));
      await loadRate();
    },

    async market() {
      const f = { collection: '', rarity: '', min: '', max: '', q: '', sort: 'new' };
      const cols = (await A.get('/nft/collections')).items;
      const grid = h('div', { class: 'nftgrid' }), more = h('button', { class: 'btn sec block', hidden: true, text: t('Показать ещё') });
      const sales = h('div', { class: 'salesfeed' }), statsEl = h('div', { class: 'chartstats' });
      const sel = (key, opts) => { const e = h('select', { 'aria-label': key }, opts.map(([v, l]) => h('option', { value: v, text: l }))); e.onchange = () => { f[key] = e.value; if (key === 'collection') loadStats(); load(true); }; return e; };
      const q = h('input', { type: 'search', placeholder: t('Поиск: название, номер, #123'), 'aria-label': t('Поиск NFT') }), min = h('input', { type: 'number', min: 1, placeholder: t('Цена от') }), max = h('input', { type: 'number', min: 1, placeholder: t('до') });
      q.oninput = debounce(() => { f.q = q.value; load(true); }, 300); min.oninput = debounce(() => { f.min = min.value; load(true); }, 400); max.oninput = debounce(() => { f.max = max.value; load(true); }, 400);
      let offset = 0;
      async function load(reset) {
        if (reset) { offset = 0; clear(grid); }
        const qs = new URLSearchParams({ sort: f.sort, limit: 24, offset }); for (const k of ['collection', 'rarity', 'min', 'max', 'q']) if (f[k]) qs.set(k, f[k]);
        const r = await A.get(`/nft/market?${qs}`);
        if (!r.items.length && !offset) grid.append(h('div', { class: 'empty', text: t('Ничего не найдено') }));
        for (const it of r.items) grid.append(nftCard(it, () => load(true)));
        offset += r.items.length; more.hidden = r.items.length < 24;
      }
      async function loadStats() {
        clear(statsEl); if (!f.collection) return;
        const c = cols.find((x) => String(x.id) === f.collection); if (!c) return;
        const st = (await A.get(`/nft/stats/${c.slug}`)).stats;
        statsEl.append(...[[t('Флор'), st.floor], [t('Продаж'), st.sales], [t('Мин. цена продаж'), st.min], [t('Макс.'), st.max], [t('Средняя'), st.avg]].map(([l, v]) => h('div', null, h('div', { class: 'hint', text: l }), h('b', { text: v == null ? '—' : fmt(v, 2) }))));
        if (st.sales < 3) statsEl.append(h('div', { class: 'hint', style: 'grid-column:1/-1', text: t('Данных о продажах пока мало — статистика приблизительная.') }));
      }
      more.onclick = () => load(false);
      pane.append(h('div', { class: 'filters' }, q, sel('collection', [['', t('Все коллекции')], ...cols.map((c) => [String(c.id), c.name])]), sel('rarity', [['', t('Любая редкость')], ...Object.keys(RARITY).map((r) => [r, rarityLabel(r)])]), h('div', { class: 'row' }, min, max),
        sel('sort', [['new', t('Сначала новые')], ['price_asc', t('Цена: по возрастанию')], ['price_desc', t('Цена: по убыванию')], ['rarity', t('По редкости')], ['number', t('По номеру')]])),
        statsEl, grid, more, h('h3', { text: t('Последние продажи') }), sales);
      const sl = (await A.get('/nft/sales')).items;
      if (!sl.length) sales.append(h('div', { class: 'empty', text: t('Продаж пока не было') }));
      for (const s of sl.slice(0, 10)) sales.append(h('div', { class: 'hrow', onclick: () => openNft(s.itemId, () => load(true)), style: 'cursor:pointer' }, h('div', { class: 'grow' }, h('b', { text: `${s.collection} #${s.number}` }), ' ', rarityChip(s.rarity)), h('div', { class: 'b', text: `${fmt(s.price)} GVAM` }), h('div', { class: 'hint', text: fmtDay(s.at) })));
      if (!cols.length) pane.prepend(h('div', { class: 'notice', text: t('Коллекций пока нет: администрация ещё не опубликовала ни одной.') }));
      await load(true);
    },

    async mine() {
      const r = await A.get('/nft/mine');
      if (!r.items.length) { pane.append(h('div', { class: 'empty' }, h('p', { text: t('У вас пока нет NFT.') }), h('button', { class: 'btn', onclick: () => show('market') }, t('Открыть рынок')))); return; }
      pane.append(h('div', { class: 'hint', text: t('Нажмите на NFT, чтобы выставить на продажу, подарить, сделать избранным или поставить фоном профиля.') }), h('div', { class: 'nftgrid' }, r.items.map((it) => nftCard(it, () => show('mine'), { owner: true }))));
    },

    async security() {
      const sec = w.security;
      const row = (title, desc, ctl) => h('div', { class: 'setrow' }, h('div', null, h('div', { text: title }), desc ? h('div', { class: 'hint', text: desc }) : null), ctl);
      const sel = h('select', { 'aria-label': t('Автоблокировка') }, [[0, t('Выключена')], [1, t('1 минута')], [5, t('5 минут')], [15, t('15 минут')], [30, t('30 минут')]].map(([v, l]) => h('option', { value: v, selected: Number(sec.autoLockMin) === v, text: l })));
      sel.onchange = async () => { try { await A.put('/wallet/prefs', { autoLockMin: Number(sel.value) }); await refreshTop(); arm(); toast(t('Сохранено')); } catch (e) { toast(e.message, { error: true }); } };
      const pub = h('input', { type: 'checkbox', checked: sec.nftPublic, 'aria-label': t('Показывать мои NFT другим') });
      pub.onchange = async () => { try { await A.put('/wallet/prefs', { nftPublic: pub.checked }); await refreshTop(); toast(t('Сохранено')); } catch (e) { toast(e.message, { error: true }); } };
      const hide = h('input', { type: 'checkbox', checked: sec.hideBalance, 'aria-label': t('Скрывать баланс') });
      hide.onchange = async () => { try { await A.put('/wallet/prefs', { hideBalance: hide.checked }); await refreshTop(); toast(t('Сохранено')); } catch (e) { toast(e.message, { error: true }); } };
      const frz = h('button', { class: `btn small ${sec.frozen ? '' : 'danger'}`, disabled: sec.frozenByStaff, onclick: async () => {
        try {
          if (sec.frozen) { const p = pinInput(); const ok = await new Promise((res) => { modal({ title: t('Разморозить кошелёк'), body: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', { text: t('Введите PIN кошелька') }), p)), onClose: () => res(false), actions: [{ label: t('Разморозить'), onClick: async () => { try { await A.post('/wallet/freeze', { on: false, pin: p.value }); res(true); } catch (e) { toast(e.message, { error: true }); return false; } } }, { label: t('Отмена'), kind: 'sec' }] }); }); if (!ok) return; }
          else { if (!(await confirmBox(t('Заморозить кошелёк?'), t('Обмен, покупки и продажи будут недоступны, пока вы не разморозите кошелёк по PIN.'), { danger: true, ok: t('Заморозить') }))) return; await A.post('/wallet/freeze', { on: true }); }
          toast(sec.frozen ? t('Кошелёк разморожен') : t('Кошелёк заморожен')); await reload();
        } catch (e) { toast(e.message, { error: true }); }
      } }, sec.frozen ? t('Разморозить') : t('Заморозить'));
      const hist = h('div', { class: 'stack' });
      pane.append(
        sec.lockedUntil ? h('div', { class: 'notice bad', text: t('PIN временно заблокирован из-за неверных попыток.') }) : null,
        sec.frozen ? h('div', { class: 'notice warn', text: sec.frozenByStaff ? t('Кошелёк заморожен администрацией. Обратитесь в поддержку.') : t('Кошелёк заморожен: операции недоступны.') }) : null,
        sec.holdUntil ? h('div', { class: 'notice', text: t('Недавно менялся PIN: крупные операции задержаны до {d}.', { d: `${fmtDay(sec.holdUntil)} ${fmtClock(sec.holdUntil)}` }) }) : null,
        row(t('PIN-код кошелька'), sec.pinSet ? t('Задан. Нужен для каждой денежной операции.') : t('Не задан — без него обмен и сделки недоступны.'), h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => openPinSetup(() => reload()) }, sec.pinSet ? t('Сменить') : t('Создать')), sec.pinSet ? h('button', { class: 'btn small sec', onclick: () => openPinReset(() => reload()) }, t('Сбросить по паролю')) : null)),
        row(t('Заморозка кошелька'), t('Мгновенно запрещает операции. Разморозка — по PIN.'), frz),
        row(t('Автоблокировка окна кошелька'), t('Закрывает экран после бездействия; для входа нужен PIN.'), sel),
        row(t('Скрывать баланс'), t('Показывать •••• вместо цифр.'), hide),
        row(t('Показывать мои NFT другим'), t('Если выключено, коллекцию видите только вы.'), pub),
        row(t('Сеансы и устройства'), t('Посмотреть входы и завершить чужие сеансы можно в настройках.'), h('button', { class: 'btn small sec', onclick: () => { m.close(); document.dispatchEvent(new Event('gvm-open-settings')); } }, t('Открыть'))),
        h('div', { class: 'notice' }, icon('shield', 'ico'), ' ', t('Защита: все суммы и получатели считаются на сервере, подтверждение одноразовое и живёт 3 минуты, после 5 неверных PIN — блокировка с нарастающей паузой, администратор не может незаметно менять баланс (каждая правка требует причины и попадает в журнал).')),
        h('h3', { text: t('Последние подтверждения') }), hist);
      const hs = (await A.get('/wallet/confirmations')).items;
      if (!hs.length) hist.append(h('div', { class: 'empty', text: t('Пока нет операций') }));
      for (const c of hs.slice(0, 12)) hist.append(h('div', { class: 'hrow' }, h('div', { class: 'grow' }, h('div', { text: tr(c.summary?.title || c.op) }), h('div', { class: 'hint', text: `${fmtDay(c.createdAt || c.at)}` })), h('span', { class: `chip ${c.status === 'done' ? 'new' : ''}`, text: ({ done: t('выполнено'), cancelled: t('отменено'), expired: t('истекло'), pending: t('ожидает'), failed: t('ошибка') })[c.status] || c.status })));
    },
  };
  show(tab); arm();
  return m;
}

function txRow(x, cur) {
  const plus = x.direction > 0;
  const kind = x.kind;
  return h('div', { class: 'hrow tx' }, h('div', { class: `txico ${plus ? 'plus' : 'minus'}` }, plus ? '+' : '−'),
    h('div', { class: 'grow' }, h('div', { class: 'gname', text: cur === 'gvam' ? gkind(kind) : gkind(kind) }), x.reason ? h('div', { class: 'hint', text: tr(x.reason) }) : null,
      h('div', { class: 'hint', text: `${fmtDay(x.createdAt || x.at)}, ${fmtClock(x.createdAt || x.at)} · № ${String(x.id).slice(0, 8)}` })),
    h('div', { style: 'text-align:right' }, h('div', { class: plus ? 'ok b' : 'bad b', text: `${plus ? '+' : '−'}${fmt(x.amount)}` }), h('div', { class: 'hint', text: `= ${fmt(x.balanceAfter)}` })));
}

// ---------- карточка NFT в списках ----------
export function nftCard(it, onChange, { owner = false } = {}) {
  const price = it.listing?.price;
  return h('button', { class: `nftcard r-${it.rarity}`, onclick: () => openNft(it.id, onChange), 'aria-label': `${it.collection || ''} #${it.number}` },
    nftArt(it, { size: 'md', animate: false }),
    h('div', { class: 'nc-meta' }, h('div', { class: 'nc-name', text: `${it.collection || ''} #${it.number}` }),
      h('div', { class: 'row', style: 'justify-content:space-between;gap:4px' }, rarityChip(it.rarity), price != null ? h('b', { class: 'nc-price', text: `${fmt(price)} GVAM` }) : (owner && it.listed ? h('span', { class: 'chip new', text: t('в продаже') }) : it.featured ? h('span', { class: 'chip', text: '★' }) : null))));
}

// ---------- подробная карточка NFT ----------
export async function openNft(id, onChange) {
  let it;
  try { it = (await A.get(`/nft/item/${encodeURIComponent(id)}`)).item; } catch (e) { toast(e.message, { error: true }); return; }
  const a = it.attrs || {};
  const body = h('div', { class: 'stack nftdetail' });
  const m = modal({ title: `${it.collection} #${it.number}`, wide: true, body, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  const rows = [
    [t('Коллекция'), it.collection], [t('Номер'), `${it.number} ${t('из')} ${it.supply}`], [t('Паттерн'), `№ ${a.pattern}`],
    [t('Редкость'), rarityChip(it.rarity)], [t('Модель'), a.model], [t('Символ'), a.symbol], [t('Фон'), `${a.bg?.[0]} → ${a.bg?.[1]}`],
    [t('Доля такого уровня редкости'), a.rarityPct != null ? `${a.rarityPct}%` : '—'], [t('Выпущен'), fmtDay(it.mintedAt)],
    [t('Владелец'), it.owner ? h('a', { href: '#', onclick: async (e) => { e.preventDefault(); const { openProfile } = await import('./panels.js'); openProfile(it.owner.id); } }, `${it.owner.displayName} (@${it.owner.username})`) : t('Казна GameVault (первичная продажа)')],
  ];
  body.append(h('div', { class: 'nftdetail-top' }, nftArt(it, { size: 'xl' }), h('div', { class: 'stack grow' },
    h('table', { class: 'attrtable' }, h('tbody', null, rows.map(([k, v]) => h('tr', null, h('th', { text: k }), h('td', null, v))))),
    it.listing ? h('div', { class: 'cf-total' }, h('span', { text: it.listing.primary ? t('Цена (первичная продажа)') : t('Цена') }), h('b', { text: `${fmt(it.listing.price)} GVAM` })) : h('div', { class: 'hint', text: t('Сейчас не продаётся.') }),
    h('div', { class: 'hint', text: t('Редкость влияет на оформление, но не гарантирует рыночную стоимость.') }))));
  const acts = h('div', { class: 'row', style: 'flex-wrap:wrap' });
  const refresh = () => { m.close(); onChange?.(); openNft(id, onChange); };
  if (it.listing && !it.mine) acts.append(h('button', { class: 'btn', onclick: () => confirmFlow('nft_buy', { listingId: it.listing.id }, { onDone: () => { m.close(); onChange?.(); openNft(id, onChange); } }) }, t('Купить за {n} GVAM', { n: fmt(it.listing.price) })));
  if (it.mine) {
    if (it.listing) acts.append(h('button', { class: 'btn sec', onclick: async () => { try { await A.post('/nft/cancel-listing', { listingId: it.listing.id }); toast(t('Объявление снято')); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, t('Снять с продажи')));
    else {
      acts.append(h('button', { class: 'btn', onclick: () => askPrice((price) => confirmFlow('nft_list', { itemId: it.id, price }, { onDone: refresh })) }, t('Выставить на продажу')));
      acts.append(h('button', { class: 'btn sec', onclick: () => pickRecipient((uid) => confirmFlow('nft_gift', { itemId: it.id, toUserId: uid }, { onDone: () => { m.close(); onChange?.(); } })) }, t('Подарить')));
    }
    acts.append(h('button', { class: 'btn sec', onclick: async () => { try { await A.post('/nft/featured', { itemId: it.id, on: !it.featured }); toast(it.featured ? t('Убрано из избранного') : t('Добавлено в избранное профиля')); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, it.featured ? t('Убрать из избранного') : '★ ' + t('В избранное')));
    acts.append(h('button', { class: 'btn sec', onclick: async () => { const { openCoverPicker } = await import('./social.js'); openCoverPicker(it); } }, t('Фон профиля / имени')));
  }
  body.append(acts);
  // история цен + владельцев
  const ph = it.priceHistory;
  if (ph.length) body.append(h('h3', { text: t('История цен') }), rateChart(ph.map((p) => ({ r: p.price, t: p.at })), { height: 90 }));
  const st = it.stats;
  body.append(h('div', { class: 'chartstats' }, ...[[t('Продаж коллекции'), st.sales], [t('Мин.'), st.min], [t('Макс.'), st.max], [t('Средняя'), st.avg], [t('Флор'), st.floor]].map(([l, v]) => h('div', null, h('div', { class: 'hint', text: l }), h('b', { text: v == null ? '—' : fmt(v, 2) })))));
  body.append(h('h3', { text: t('История владения') }), h('div', { class: 'stack' }, it.history.length ? it.history.map((x) => h('div', { class: 'hrow' }, h('div', { class: 'grow' }, h('div', { text: ({ mint: t('Выпуск'), primary: t('Первичная покупка'), sale: t('Продажа'), transfer: t('Передача'), admin_return: t('Возврат в казну') })[x.kind] || x.kind }), h('div', { class: 'hint', text: `${x.from ? '@' + x.from : '—'} → ${x.to ? '@' + x.to : t('казна')}` })), x.price != null ? h('b', { text: `${fmt(x.price)} GVAM` }) : null, h('span', { class: 'hint', text: fmtDay(x.at) }))) : h('div', { class: 'empty', text: t('Пока пусто') })));
  return m;
}

function askPrice(done) {
  const p = h('input', { type: 'number', min: 1, max: 10_000_000, step: 1, inputmode: 'numeric', placeholder: t('Цена в GVAM') });
  modal({ title: t('Цена продажи'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Целое число GVAM. Комиссию рынка и итог вы увидите на следующем шаге.') }), p), actions: [{ label: t('Далее'), onClick: () => { const n = Number(p.value); if (!Number.isInteger(n) || n < 1) { toast(t('Введите целую цену'), { error: true }); return false; } done(n); } }, { label: t('Отмена'), kind: 'sec' }] });
}
export function pickRecipient(done) {
  const peers = [];
  for (const c of S.convs.values()) if (c.kind === 'dm') { const p = C.peerOf(c); if (p && !p.deleted && !p.isBlocked) peers.push(p); }
  const sel = h('select', { 'aria-label': t('Получатель') }, [h('option', { value: '', text: t('— выберите получателя —') }), ...peers.map((p) => h('option', { value: p.id, text: `${p.displayName} (@${p.username})` }))]);
  modal({ title: t('Кому подарить'), body: h('div', { class: 'stack' }, sel, h('p', { class: 'hint', text: t('Передача NFT необратима: вернуть его можно только по согласию нового владельца.') })), actions: [{ label: t('Далее'), onClick: () => { if (!sel.value) { toast(t('Выберите получателя'), { error: true }); return false; } done(Number(sel.value)); } }, { label: t('Отмена'), kind: 'sec' }] });
}

/** Раздел NFT в профиле: избранные сверху, остальные — по запросу. Скрытая коллекция другим не показывается. */
export function profileNft(userId, { self = false } = {}) {
  const box = h('div', { class: 'stack', style: 'text-align:left' });
  A.get(`/users/${userId}/nft`).then((r) => {
    if (r.hidden) { box.append(h('div', { class: 'hint', text: t('Коллекция NFT скрыта владельцем.') })); return; }
    if (!r.items.length) { if (self) box.append(h('div', { class: 'hint', text: t('NFT-коллекция пуста. Загляните на рынок: Меню → Кошелёк → Рынок NFT.') })); return; }
    const fav = r.items.filter((x) => x.featured), rest = r.items.filter((x) => !x.featured);
    if (fav.length) box.append(h('h4', { class: 'sect', text: '★ ' + t('Избранные NFT') }), h('div', { class: 'nftgrid sm' }, fav.map((x) => nftCard(x, null))));
    if (rest.length) box.append(h('h4', { class: 'sect', text: t('NFT-коллекция') + ` (${rest.length})` }), h('div', { class: 'nftgrid sm' }, rest.slice(0, 12).map((x) => nftCard(x, null))), rest.length > 12 ? h('div', { class: 'hint', text: t('и ещё {n}…', { n: rest.length - 12 }) }) : null);
  }).catch(() => {});
  return box;
}
