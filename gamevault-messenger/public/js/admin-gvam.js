// Админ-панель: экономика GVAM, верификации и заявки, чат поддержки (для сотрудников), панель владельца.
// Любое действие проверяется на сервере отдельным правом; правки балансов и курса требуют причины и пишутся в журнал.
import { h, clear, icon, modal, toast, confirmBox, reauthBox, fmtDay, fmtClock, debounce } from './ui.js';
import { t, tr } from './i18n.js';
import { S } from './state.js';
import * as A from './api.js';
import { can } from './labels.js';
import { rateChart } from './gvam.js';
import { vbadge, VERIFY_KINDS } from './nftart.js';
import { sfx } from './sounds.js';

const errToast = (e) => toast(e.message, { error: true });
const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
const fmt = (n, d = 0) => Number(n).toLocaleString(undefined, { maximumFractionDigits: d });
const stat = (l, v) => h('div', { class: 'stat' }, h('div', { class: 'hint', text: l }), h('b', { text: v }));
const subTabs = (defs, cur, set) => h('div', { class: 'tabs', role: 'tablist' }, defs.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(cur === k), onclick: () => set(k) }, l)));

/** Поиск пользователя для админских форм. */
function userPick() {
  const inp = h('input', { type: 'search', placeholder: t('Имя, @username или #номер'), 'aria-label': t('Пользователь') }), res = h('div', { class: 'hint' }), chosen = { id: null, name: '' };
  inp.addEventListener('input', debounce(async () => {
    chosen.id = null; const q = inp.value.trim(); if (q.length < 2) { clear(res); return; }
    try { const r = await A.get(`/admin/users?q=${encodeURIComponent(q)}&limit=6`); clear(res); for (const u of r.items) res.append(h('button', { type: 'button', class: 'btn small sec', style: 'margin:2px', onclick: () => { chosen.id = u.id; chosen.name = u.username; inp.value = `@${u.username} (#${u.id})`; clear(res); } }, `${u.displayName} @${u.username}`)); if (!r.items.length) res.textContent = t('Ничего не найдено'); } catch (e) { res.textContent = e.message; }
  }, 250));
  return { el: h('div', { class: 'stack', style: 'gap:4px' }, inp, res), chosen };
}

// ================= GVAM =================
export async function viewGvam(pane) {
  let sub = 'overview';
  const bar = h('div'), body = h('div', { class: 'stack' });
  pane.append(bar, body);
  const show = async (k) => { sub = k; clear(bar).append(subTabs([['overview', t('Курс и рынок')], ['settings', t('Настройки')], ['adjust', t('Баланс')], ['tx', t('Операции')], ['susp', t('Подозрительное')]], sub, show)); clear(body); await V[k]().catch(errToast); };
  const reason = (label = t('Причина (обязательно, попадёт в журнал)')) => h('input', { maxlength: 300, placeholder: label, 'aria-label': label });
  const V = {
    async overview() {
      const o = await A.get('/admin/gvam/overview'); const s = o.stats;
      body.append(h('div', { class: 'stats' }, stat(t('Курс'), `${fmt(s.rate, 4)} GVC`), stat(t('В обращении'), `${fmt(s.circulating)} GVAM`), stat(t('Держателей'), fmt(s.holders)), stat(t('Обменов за 24 ч'), `${s.exchanges24h} · ${fmt(s.exchangeVolume24h)} GVAM`), stat(t('Резерв GVC'), fmt(s.reserveGvc)), stat(t('Комиссии, GVC'), fmt(s.feesGvc)), stat(t('Комиссии, GVAM'), fmt(s.feesGvam)), stat(t('Сожжено GVAM'), fmt(s.burnedGvam))), rateChart(o.rate.points));
      if (o.canManage) {
        const rate = h('input', { type: 'number', step: '0.0001', min: 0.0001, placeholder: t('Новый курс, GVC за 1 GVAM') }), why = reason();
        body.append(h('h3', { text: t('Ручное изменение курса') }), h('div', { class: 'notice', text: t('Изменение попадает в журнал администратора с вашим именем и причиной. Автомодель продолжит работать от нового значения, если она включена.') }), rate, why,
          h('button', { class: 'btn', onclick: async () => { if (!(await confirmBox(t('Изменить курс?'), t('Курс {n} GVC за 1 GVAM будет установлен сразу.', { n: rate.value }), { ok: t('Установить') }))) return; try { await A.post('/admin/gvam/rate', { rate: Number(rate.value), reason: why.value }); toast(t('Курс обновлён')); show('overview'); } catch (e) { errToast(e); } } }, t('Установить курс')));
      }
    },
    async settings() {
      const o = await A.get('/admin/gvam/overview'); const s = o.settings;
      if (!o.canManage) { body.append(h('div', { class: 'notice', text: t('Только просмотр: нет права управлять GVAM.') })); }
      const why = reason();
      const tog = (key, label) => { const c = h('input', { type: 'checkbox', checked: !!s[key], disabled: !o.canManage, 'aria-label': label }); c.onchange = () => save(key, c.checked ? 1 : 0, c); return h('label', { class: 'setrow' }, h('div', null, label), c); };
      async function save(key, value, ctl) { try { await A.put('/admin/gvam/settings', { key, value, reason: why.value }); toast(t('Сохранено')); } catch (e) { errToast(e); if (ctl) ctl.checked = !ctl.checked; } }
      const num = (key, label, scale = 1, step = 1) => { const i = h('input', { type: 'number', step, value: s[key] / scale, disabled: !o.canManage }); const b = h('button', { class: 'btn small', disabled: !o.canManage, onclick: () => save(key, Math.round(Number(i.value) * scale)) }, t('Сохранить')); return h('div', { class: 'setrow' }, h('div', null, label), h('div', { class: 'row' }, i, b)); };
      body.append(why, tog('enabled', t('GVAM включён')), tog('exchange_enabled', t('Обмен включён')), tog('market_enabled', t('Рынок NFT включён')), tog('paused', t('Пауза всех операций (экстренно)')), tog('auto_model', t('Автоматическая модель курса')),
        num('sensitivity_bp', t('Чувствительность к спросу, б.п. (100 = 1%)')), num('fee_exchange_bp', t('Комиссия обмена, б.п. (100 = 1%)')), num('fee_market_bp', t('Комиссия рынка, б.п. (100 = 1%)')), num('exchange_daily_max', t('Дневной лимит обмена на человека, GVAM')), num('exchange_min', t('Минимум за обмен, GVAM')),
        num('min_rate_e4', t('Минимальный курс, GVC'), 1e4, 0.0001), num('max_rate_e4', t('Максимальный курс, GVC'), 1e4, 0.0001), num('base_rate_e4', t('Начальный курс (для новых расчётов), GVC'), 1e4, 0.0001),
        h('div', { class: 'hint', text: t('Каждое изменение записывается в журнал администратора. Поле «причина» — выше.') }));
    },
    async adjust() {
      const o = await A.get('/admin/gvam/overview');
      if (!o.canAdjust) { body.append(h('div', { class: 'notice', text: t('Корректировка баланса требует отдельного права «gvam.adjust».') })); return; }
      const up = userPick(), amount = h('input', { type: 'number', min: 1, step: 1, placeholder: t('Сумма GVAM') }), type = h('select', null, [['credit', t('Начислить')], ['debit', t('Списать')]].map(([v, l]) => h('option', { value: v, text: l }))), why = reason();
      body.append(h('div', { class: 'notice warn', text: t('Корректировка видна пользователю в его истории с пометкой «администрацией» и записывается в неизменяемый журнал: кто, когда, сколько и почему.') }), field(t('Пользователь'), up.el), type, amount, why,
        h('button', { class: 'btn', onclick: async (e) => { const btn = e.currentTarget; if (!up.chosen.id) return toast(t('Выберите пользователя'), { error: true }); if (!(await confirmBox(t('Подтвердите корректировку'), `${type.value === 'credit' ? t('Начислить') : t('Списать')} ${amount.value} GVAM → @${up.chosen.name}`, { ok: t('Выполнить'), danger: type.value === 'debit' }))) return; btn.disabled = true; try { await A.post('/admin/gvam/adjust', { userId: up.chosen.id, type: type.value, amount: Number(amount.value), reason: why.value }); sfx.play('coin'); toast(t('Готово')); amount.value = ''; why.value = ''; } catch (er) { errToast(er); } finally { btn.disabled = false; } } }, t('Выполнить')),
        h('h3', { text: t('Заморозка кошелька пользователя') }), h('div', { class: 'row' }, h('button', { class: 'btn small danger', onclick: () => frz(true) }, t('Заморозить')), h('button', { class: 'btn small sec', onclick: () => frz(false) }, t('Разморозить'))));
      async function frz(on) { if (!up.chosen.id) return toast(t('Выберите пользователя'), { error: true }); try { await A.post(`/admin/wallet/${up.chosen.id}/freeze`, { on, reason: why.value }); toast(t('Готово')); } catch (e) { errToast(e); } }
    },
    async tx() {
      const [tx, ex] = await Promise.all([A.get('/admin/gvam/transactions'), A.get('/admin/gvam/exchanges')]);
      body.append(h('h3', { text: t('Последние операции GVAM') }), ...tx.items.slice(0, 40).map((x) => h('div', { class: 'hrow' }, h('div', { class: 'grow' }, h('b', { text: `@${x.username || x.userId}` }), ' ', x.kind, x.reason ? h('div', { class: 'hint', text: tr(x.reason) }) : null, h('div', { class: 'hint', text: `${fmtDay(x.at)} ${fmtClock(x.at)}${x.actorId ? ` · ${t('админ')} #${x.actorId}` : ''}` })), h('b', { class: x.direction > 0 ? 'ok' : 'bad', text: `${x.direction > 0 ? '+' : '−'}${fmt(x.amount)}` }))),
        h('h3', { text: t('Последние обмены') }), ...ex.items.slice(0, 30).map((x) => h('div', { class: 'hrow' }, h('div', { class: 'grow' }, `@${x.username || x.userId} · ${x.dir === 'buy' ? t('купил') : t('продал')} ${fmt(x.gvam)} GVAM`, h('div', { class: 'hint', text: `${t('курс')} ${fmt(x.rate, 4)} · ${fmtDay(x.at)} ${fmtClock(x.at)}` })), h('b', { text: `${fmt(x.total)} GVC` }))));
    },
    async susp() {
      const r = await A.get('/admin/gvam/suspicious');
      body.append(h('div', { class: 'hint', text: t('За последние 24 часа. Автоматически никто не блокируется — решение за человеком.') }), h('h3', { text: t('Крупные операции') }), ...(r.large.length ? r.large.map((x) => h('div', { class: 'hrow' }, h('div', { class: 'grow' }, `@${x.username} · ${x.kind}`, h('div', { class: 'hint', text: fmtDay(x.at) })), h('b', { text: fmt(x.amount) }))) : [h('div', { class: 'empty', text: t('Нет') })]),
        h('h3', { text: t('Частые подтверждения') }), ...(r.busy.length ? r.busy.map((x) => h('div', { class: 'hrow' }, `#${x.userId}`, h('b', { text: `${x.ops}` }))) : [h('div', { class: 'empty', text: t('Нет') })]),
        h('h3', { text: t('Неверные PIN') }), ...(r.pinFailures.length ? r.pinFailures.map((x) => h('div', { class: 'hrow' }, `@${x.username}`, h('b', { text: `${x.failed}` }))) : [h('div', { class: 'empty', text: t('Нет') })]));
    },
  };
  await show(sub);
}

// ================= Верификации =================
export async function viewVerify(pane) {
  let sub = 'list';
  const bar = h('div'), body = h('div', { class: 'stack' }); pane.append(bar, body);
  const canReview = can(S.me, 'verify.review') || S.me.role === 'owner';
  const show = async (k) => { sub = k; clear(bar).append(subTabs([['list', t('Выданные')], ['grant', t('Выдать')], ...(canReview ? [['req', t('Заявки из бота')]] : []), ['priv', t('Привилегии')]], sub, show)); clear(body); await V[k]().catch(errToast); };
  const V = {
    async list() {
      const r = await A.get('/admin/verify');
      if (!r.items.length) body.append(h('div', { class: 'empty', text: t('Верифицированных аккаунтов пока нет.') }));
      for (const x of r.items) body.append(h('div', { class: 'hrow' }, vbadge(x.kind, 22), h('div', { class: 'grow' }, h('b', { text: `${x.displayName} @${x.username}` }), h('div', { class: 'hint', text: `${VERIFY_KINDS[x.kind].label()} · ${fmtDay(x.at)}${x.note ? ' · ' + x.note : ''}` })),
        h('button', { class: 'btn small danger', onclick: async () => { const why = prompt(t('Причина снятия (обязательно):')); if (!why) return; try { await A.post('/admin/verify/revoke', { userId: x.userId, reason: why }); toast(t('Верификация снята')); show('list'); } catch (e) { errToast(e); } } }, t('Снять'))));
    },
    async grant() {
      const r = await A.get('/admin/verify'); const up = userPick();
      const kinds = ['developer', 'team', 'community'].filter((k) => r.canGrant[k]);
      if (!kinds.length) { body.append(h('div', { class: 'notice', text: t('У вас нет права выдавать верификацию. Его можно включить в разделе «Роли и права» (verify.grant).') })); return; }
      const kind = h('select', null, kinds.map((k) => h('option', { value: k, text: VERIFY_KINDS[k].label() }))), note = h('input', { maxlength: 120, placeholder: t('Заметка (необязательно)') });
      body.append(h('div', { class: 'notice', text: t('«От разработчика» выдаёт только владелец: жалобы идут только ему, админы такой аккаунт тронуть не могут. «От команды администрации»: жалобы видят только админы, наказать может только владелец. «По заявке» — выдаётся ботом, владелец тоже может выдать.') }), field(t('Пользователь'), up.el), field(t('Вид верификации'), kind), note,
        h('button', { class: 'btn', onclick: async () => { if (!up.chosen.id) return toast(t('Выберите пользователя'), { error: true }); try { await A.post('/admin/verify/grant', { userId: up.chosen.id, kind: kind.value, note: note.value }); sfx.play('ok'); toast(t('Верификация выдана')); show('list'); } catch (e) { errToast(e); } } }, t('Выдать')));
    },
    async req() {
      const r = await A.get('/admin/verify/requests?status=pending');
      if (!r.items.length) body.append(h('div', { class: 'empty', text: t('Заявок нет.') }));
      for (const x of r.items) { const note = h('input', { maxlength: 200, placeholder: t('Комментарий (необязательно)') }); body.append(h('div', { class: 'card' }, h('b', { text: `${x.displayName} @${x.username}` }), h('div', { class: 'hint', text: `${t('на сайте с')} ${fmtDay(x.userSince)} · ${fmtDay(x.at)}` }), h('p', { style: 'white-space:pre-wrap', text: x.body }), note,
        h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => decide(x.id, true, note.value) }, t('Одобрить')), h('button', { class: 'btn small danger', onclick: () => decide(x.id, false, note.value) }, t('Отклонить'))))); }
      async function decide(id, approve, note) { try { await A.post(`/admin/verify/requests/${id}`, { approve, note }); toast(t('Готово')); show('req'); } catch (e) { errToast(e); } }
    },
    async priv() {
      const r = await A.get('/admin/verify'); const s = r.settings; const canSet = can(S.me, 'settings.manage') || S.me.role === 'owner';
      const tog = (key, label, desc) => { const c = h('input', { type: 'checkbox', checked: !!s[key], disabled: !canSet, 'aria-label': label }); c.onchange = async () => { try { await A.put('/admin/verify/settings', { key, value: c.checked }); toast(t('Сохранено')); } catch (e) { errToast(e); c.checked = !c.checked; } }; return h('label', { class: 'setrow' }, h('div', null, h('div', { text: label }), h('div', { class: 'hint', text: desc })), c); };
      body.append(h('div', { class: 'notice', text: t('Привилегии верифицированных аккаунтов. Закрытая схема жалоб работает всегда и отключению не подлежит.') }),
        tog('trust_label', t('Знак и подпись «Аккаунт верифицировано GVVOF»'), t('Доверие пользователей: значок рядом с именем и подпись в профиле.')),
        tog('search_boost', t('Приоритет в поиске людей'), t('Верифицированные аккаунты показываются первыми.')),
        tog('spam_immunity', t('Защита от автоматической спам-блокировки'), t('Система не блокирует их сама; ручные решения модерации действуют как обычно.')),
        tog('apply_enabled', t('Приём заявок в боте @Verification'), t('Если выключить, пункт «Подать заявку» временно не работает.')));
    },
  };
  await show(sub);
}

// ================= Поддержка (сотрудники) =================
export async function viewSupport(pane) {
  let status = 'open', mine = false; const bar = h('div'), body = h('div', { class: 'stack' }); pane.append(bar, body);
  const onSup = () => { if (document.body.contains(pane)) list(); }; document.addEventListener('gvm-support', onSup);
  async function list() {
    clear(bar).append(h('div', { class: 'row' }, subTabs([['open', t('Открытые')], ['closed', t('Закрытые')]], status, (k) => { status = k; list(); }), h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: mine, onchange: (e) => { mine = e.target.checked; list(); } }), t('Только мои'))));
    clear(body);
    const r = await A.get(`/admin/support/threads?status=${status}${mine ? '&mine=1' : ''}`);
    if (!r.items.length) body.append(h('div', { class: 'empty', text: t('Обращений нет.') }));
    for (const x of r.items) body.append(h('button', { class: 'hrow', style: 'width:100%;text-align:left;background:none;border:0;border-bottom:1px solid var(--line)', onclick: () => open(x.id) }, h('div', { class: 'grow' }, h('b', { text: x.subject }), h('div', { class: 'hint', text: `#${x.userId} · ${fmtDay(x.updatedAt)} ${fmtClock(x.updatedAt)}${x.assignedTo ? ` · ${t('назначено')} #${x.assignedTo}` : ''}` })), x.lastFrom === 'user' ? h('span', { class: 'chip new', text: t('ждёт ответа') }) : null));
  }
  async function open(id) {
    const r = await A.get(`/admin/support/threads/${id}`);
    const feed = h('div', { class: 'botfeed' }, r.messages.map((x) => h('div', { class: `bmsg ${x.kind === 'user' ? '' : 'me'} ${x.kind === 'note' ? 'note' : ''}` }, h('div', { class: 'hint', text: `${x.kind === 'note' ? t('Внутренняя заметка') : x.kind === 'user' ? t('Пользователь') : '@' + (x.sender || t('сотрудник'))} · ${fmtDay(x.at)} ${fmtClock(x.at)}` }), x.body)));
    const ta = h('textarea', { rows: 3, maxlength: 2000, placeholder: t('Ответ или заметка') }), note = h('input', { type: 'checkbox' });
    clear(body).append(h('div', { class: 'row', style: 'justify-content:space-between' }, h('button', { class: 'btn small sec', onclick: list }, '← ' + t('Назад')), h('div', { class: 'row' }, h('button', { class: 'btn small sec', onclick: async () => { try { await A.post(`/admin/support/threads/${id}/assign`, { userId: S.me.id }); toast(t('Назначено вам')); open(id); } catch (e) { errToast(e); } } }, t('Взять себе')), r.thread.status === 'open' ? h('button', { class: 'btn small', onclick: async () => { try { await A.post(`/admin/support/threads/${id}/close`); list(); } catch (e) { errToast(e); } } }, t('Закрыть')) : null)),
      h('h3', { text: r.thread.subject }), h('div', { class: 'hint', text: t('Пользователь #{id}. Чат не шифруется сквозным шифрованием и виден сотрудникам поддержки.', { id: r.thread.userId }) }), feed, ta, h('label', { class: 'row' }, note, t('Внутренняя заметка (пользователь не увидит)')),
      h('button', { class: 'btn', onclick: async () => { try { await A.post(`/admin/support/threads/${id}/messages`, { body: ta.value, note: note.checked }); sfx.play('pop'); open(id); } catch (e) { errToast(e); } } }, t('Отправить')));
    feed.scrollTop = feed.scrollHeight;
  }
  await list();
}

// ================= Панель владельца =================
export async function viewOwner(pane,openAppeals) {
  const o = await A.get('/admin/owner/overview');
  const c = o.counts;
  pane.append(h('div', { class: 'ownerhero' }, icon('shield', 'ico xl'), h('div', null, h('b', { text: t('Панель владельца') }), h('div', { class: 'hint', text: `GameVault ${o.version} · Node ${o.node} · ${o.db === 'postgres' ? 'PostgreSQL (Neon)' : 'SQLite'} · ${t('работает')} ${Math.round(o.uptimeSec / 60)} ${t('мин')}` }))),
    h('a',{class:'btn primary',href:'/control',text:t('Управление доступом к сайту')}),
    h('div',{class:'stats'},stat(t('Активные баны'),fmt(o.safety.bans)),stat(t('Спам-блокировки'),fmt(o.safety.spam)),
      stat(t('Расширенные запреты'),fmt(o.safety.linked)),h('button',{class:'btn sec',type:'button',onclick:openAppeals,text:t('Открытые апелляции')+' · '+fmt(o.safety.appeals)})),
    o.deletedBans?.length?h('details',null,
      h('summary',{text:t('Блокировки браузеров удалённых аккаунтов')+' · '+o.deletedBans.length}),
      ...o.deletedBans.map(b=>{
        const label='№'+b.id+' · '+t('Браузеров под ограничением')+' '+b.browsers+' · '+t('до {date}',{date:new Date(b.until_at).toLocaleString()});
        return h('div',{class:'setrow'},h('span',{text:label}),h('button',{class:'btn small sec',text:t('Снять наказание'),onclick:async()=>{
          const auth=await reauthBox(t('Снять наказание'),label+' · '+t('Будут сняты все ограничения этого бана. Аккаунт останется удалённым.'),{reason:true,danger:true});
          if(!auth) return;
          try{
            await A.post('/admin/sanctions/'+b.id+'/revoke',auth);
            await viewOwner(clear(pane),openAppeals);
          }catch(e){errToast(e);}
        }}));
      })):null,
    h('div',{class:'hint',text:o.phoneRequired?t('Проверка номера включена'):t('Проверка номера выключена')}),
    h('div', { class: 'stats' }, ...Object.entries(c).map(([k, v]) => stat(({ users: t('Пользователей'), staff: t('Сотрудников'), verified: t('Верифицировано'), openSupport: t('Обращений в поддержку'), pendingVerify: t('Заявок на верификацию'), nft: t('NFT выпущено'), ownerReports: t('Жалоб, адресованных владельцу') })[k] || k, fmt(v)))),
    h('div', { class: 'notice', text: o.imagegen.configured ? t('Провайдер генерации изображений подключён.') : t('Провайдер генерации изображений не подключён (см. README: переменные IMAGEGEN_*). Студия работает с загрузкой фото и локальным NFT-стилизатором.') }),
    h('div', { class: 'notice', text: t('Только у владельца: выдача верификации «от разработчика», наказание аккаунтов «от команды», разбор заявок из бота, все жалобы на аккаунты «от разработчика» и «по заявке». Остальные права настраиваются в «Роли и права».') }));
}
