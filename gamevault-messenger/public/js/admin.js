// Админ-панель. Видимость вкладок и кнопок зависит от прав роли (S.me.perms), но решает всегда сервер: каждая операция проверяется там.
// Переписка зашифрована — здесь её нет и быть не может. Цитаты в жалобах приложены авторами добровольно и не проверяются.
import { h, clear, icon, modal, toast, confirmBox, reauthBox, fileToBytes } from './ui.js';
import { t } from './i18n.js';
import { S } from './state.js';
import * as A from './api.js';
import { viewEconomy, viewGifts } from './admin-economy.js';
import { viewGvam, viewVerify, viewSupport, viewOwner } from './admin-gvam.js';
import { viewGameCases } from './admin-games.js';
import { viewErrorCodes } from './admin-errors.js';
import { viewStudio } from './studio.js';
import { viewDashboard, viewLogs, viewCallMon, viewSystem, viewAlerts } from './admin-monitor.js';
import { can, roleLabel, reportCategory, reportStatus, sanctionKind, durationLabel, DURATIONS, REPORT_CATEGORIES, REPORT_STATUSES, newsCategory, NEWS_CATEGORIES, fmtDt, toLocalInput, fromLocalInput } from './labels.js';

const PERM_LABELS = () => ({
  'games.view':t('Просмотр игровых жалоб'), 'games.moderate':t('Модерация сетевых шахмат'),
  'logs.view':t('Просмотр событий'), 'logs.export':t('Экспорт событий'), 'monitor.view':t('Мониторинг системы и звонков'),
  'alerts.view':t('Просмотр оповещений'), 'alerts.manage':t('Обработка оповещений'),
  'stats.view': t('Просмотр статистики'), 'users.view': t('Просмотр пользователей'), 'users.view_private': t('Видеть email и IP-адреса'),
  'users.block': t('Блокировка аккаунтов'), 'users.mute': t('Запрет отправки сообщений'), 'users.warn': t('Предупреждения'),
  'users.spamblock': t('Спам-блокировка'), 'users.sanction_revoke': t('Отмена наказаний'), 'users.sessions_kill': t('Завершение сеансов'),
  'sanctions.permanent': t('Бессрочные наказания'), 'roles.assign': t('Управление ролями'), 'reports.view': t('Просмотр жалоб'),
  'reports.handle': t('Обработка жалоб'), 'reports.assign': t('Назначение ответственного'), 'reports.reply': t('Ответы и запросы материалов'),
  'appeals.handle': t('Рассмотрение апелляций'), 'news.manage': t('Управление новостями'), 'audit.view': t('Просмотр журнала'), 'settings.manage': t('Настройки сервера'),
  'nft.manage': t('Gift Studio: NFT и изображения'), 'gvam.view': t('Просмотр GVAM'), 'gvam.manage': t('Управление GVAM, курсом и рынком'), 'gvam.adjust': t('Корректировка балансов GVAM (с причиной)'), 'verify.grant': t('Выдача верификации'), 'verify.review': t('Заявки на верификацию из бота'), 'support.reply': t('Чат поддержки: ответы'),
  'gifts.manage': t('Каталог подарков и выдача'), 'economy.view': t('Просмотр экономики'), 'economy.adjust': t('Начисление и списание GVC'), 'economy.settings': t('Настройки экономики'),
});
const EVENT_LABELS = () => ({
  admin_chess_recheck:t('Повторная проверка партии'),
  admin_game_review:t('Решение по шахматной партии'),
  login_ok: t('Вход'), login_failed: t('Неудачный вход'), login_blocked_ban: t('Вход заблокирован (бан)'), login_new_device: t('Вход с нового устройства'),
  register: t('Регистрация'), account_deleted: t('Аккаунт удалён'), password_changed: t('Смена пароля'), password_reset_requested: t('Запрос сброса пароля'),
  password_reset_done: t('Пароль сброшен'), email_verified: t('Email подтверждён'), logout_all: t('Выход на всех устройствах'), sessions_ended_others: t('Завершены другие сеансы'),
  recovery_code_used: t('Использован резервный код 2FA'), key_published: t('Опубликован ключ'), key_backup_saved: t('Сохранена копия ключей'),
  group_created: t('Группа создана'), chat_ttl: t('Изменено автоудаление'), user_blocked: t('Пользователь заблокирован пользователем'),
  admin_delete_user: t('Аккаунт удалён администратором'), admin_logout_all: t('Принудительное завершение сеансов'), admin_reset_link: t('Выдана ссылка сброса пароля'),
  admin_role: t('Смена роли'), admin_settings: t('Изменены настройки'), role_perms_changed: t('Изменены права роли'),
  sanction_ban: t('Блокировка'), sanction_mute: t('Запрет отправки'), sanction_warn: t('Предупреждение'), sanction_spam: t('Спам-блокировка'), sanction_revoked: t('Наказание снято'),
  spam_auto_block: t('Автоматическая спам-блокировка'), report_created: t('Создана жалоба'), report_assign: t('Назначен ответственный'),
  report_evidence_request: t('Запрошены материалы'), report_reviewing: t('Жалоба на рассмотрении'), report_resolved: t('Жалоба решена'), report_dismissed: t('Жалоба отклонена'),
  appeal_created: t('Создана апелляция'), news_create: t('Новость создана'), news_update: t('Новость изменена'), news_delete: t('Новость удалена'), news_image: t('Изображение новости'), news_image_removed: t('Изображение новости удалено'),
  economy_credit: t('Начисление GVC'), economy_debit: t('Списание GVC'), economy_refund: t('Возврат покупки'), economy_settings: t('Настройки экономики изменены'),
  gift_create: t('Подарок создан'), gift_update: t('Подарок изменён'), gift_image: t('Изображение подарка'), gift_image_remove: t('Изображение подарка удалено'), gift_delete: t('Подарок удалён'), gift_grant: t('Подарок выдан'), gift_revoke: t('Подарок изъят'),
  'gvam.rate.manual': t('Курс GVAM изменён вручную'), 'gvam.setting': t('Настройка GVAM изменена'), 'gvam.adjust': t('Корректировка баланса GVAM'), 'nft.collection.publish': t('Коллекция NFT опубликована'), 'verify.grant': t('Выдана верификация'), 'verify.revoke': t('Снята верификация'), 'verify.decide': t('Решение по заявке'), 'recovery.key.create': t('Создан ключ восстановления'), 'recovery.done': t('Пароль восстановлен по ключу'), 'wallet.pin.locked': t('PIN кошелька заблокирован'), 'admin.wallet.freeze': t('Кошелёк заморожен администратором'), 'admin.wallet.unfreeze': t('Кошелёк разморожен администратором'),
  ghost_on: t('Режим «Призрак» включён'), ghost_off: t('Режим «Призрак» выключен'),
});
const evLabel = (e) => EVENT_LABELS()[e] || e;
const errToast = (e) => toast(e.message, { error: true });
const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
const sel = (opts, value = '') => h('select', null, opts.map(([v, l]) => h('option', { value: v, selected: v === value, text: l })));

export function openAdmin() {
  const groups = [
    [t('Обзор'), [
      ['dash', t('Главная'), 'stats.view','layers',viewDashboard],
      ['stats',t('Статистика'),'stats.view','poll',viewStats],
      ['alerts',t('Оповещения'),'alerts.view','bell',viewAlerts],
    ]],
    [t('Модерация'), [
      ['users',t('Пользователи'),'users.view','users',viewUsers],
      ['reports',t('Жалобы'),'reports.view','flag',viewReports],
      ['games',t('Игры'),'games.view','games',viewGameCases],
      ['verify',t('Верификации'),'users.view','check',viewVerify],
      ['support',t('Поддержка'),'support.reply','reply',viewSupport],
      ['news',t('Новости'),'news.manage','megaphone',viewNews],
    ]],
    [t('Экономика'), [
      ['economy',t('Экономика'),'economy.view','wallet',viewEconomy],
      ['gvam','GVAM','gvam.view','coin',viewGvam],
      ['gifts',t('Подарки'),'gifts.manage','gift',viewGifts],
      ['studio',t('Студия'),'nft.manage','palette',viewStudio],
    ]],
    [t('Диагностика'), [
      ['sys',t('Система'),'monitor.view','screen',viewSystem],
      ['callmon',t('Звонки'),'monitor.view','phone',viewCallMon],
      ['errors',t('Коды ошибок'),'logs.view','search',viewErrorCodes],
      ['logs',t('События'),'logs.view','clock',viewLogs],
      ['audit',t('Журнал действий'),'audit.view','archive',viewAudit],
    ]],
    [t('Управление'), [
      ['roles',t('Роли и права'),'roles.assign','shield',viewRoles],
      ['settings',t('Настройки'),'settings.manage','gear',viewSettings],
      ['owner',t('Владелец'),null,'lock',viewOwner],
    ]],
  ];
  const views = new Map();
  const bar = h('nav',{class:'tabs admin-nav','aria-label':t('Раздел админ-панели')});
  const picker = h('select',{class:'admin-select','aria-label':t('Раздел админ-панели'),onchange:e=>show(e.target.value)});
  const pane = h('section',{class:'admin-pane'});
  for(const [label,items] of groups) {
    const visible = items.filter(([, ,perm]) => perm ? can(S.me,perm) : S.me.role === 'owner');
    if(!visible.length) continue;
    const group = h('optgroup',{label});
    bar.append(h('b',{class:'admin-group',text:label}));
    for(const [key,title,,glyph,view] of visible) {
      const button = h('button',{type:'button',dataset:{key},onclick:()=>show(key)},icon(glyph),title);
      bar.append(button);
      group.append(h('option',{value:key,text:title}));
      views.set(key,{button,view,title});
    }
    picker.append(group);
  }
  if(!views.size) return toast(t('Недостаточно прав.'), {error:true});
  const win = modal({title:t('Админ-панель')+' · '+roleLabel(S.me.role),wide:true,
    body:h('div',{class:'admin-shell'},bar,picker,pane)});
  win.el.classList.add('adminbox');
  async function show(key,filter) {
    const {title,view} = views.get(key);
    picker.value = key;
    for(const [k,{button}] of views) {
      if(k === key) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
    const target = h('div',{class:'stack admin-view',dataset:{section:key}});
    const loader = h('div',{class:'spinner'});
    pane.setAttribute('aria-busy','true');
    pane.replaceChildren(h('h2',{text:title}),loader,target);
    pane.scrollTop = 0;
    try {
      if(key==='owner') await view(target,()=>show('reports','appeal'));
      else if(key==='reports') await view(target,filter);
      else await view(target);
    }
    catch(e) {
      if(!target.isConnected) return;
      target.replaceChildren(h('div',{class:'notice',role:'alert',text:t('Не удалось загрузить раздел')}),
        h('button',{class:'btn sec',onclick:()=>show(key)},t('Повторить')));
      errToast(e);
    } finally {
      loader.remove();
      if(target.isConnected) pane.setAttribute('aria-busy','false');
    }
  }
  show(views.keys().next().value);
}

// ---------- Обзор ----------
async function viewStats(pane) {
  const s = await A.get('/admin/stats');
  const items = [[t('Пользователей'), s.users], [t('Активных за 24 ч'), s.activeLast24h], [t('Онлайн'), s.online], [t('Не подтвердили email'), s.pending], [t('Заблокировано'), s.banned], [t('Чатов'), s.conversations], [t('Групп'), s.groups], [t('Сообщений'), s.messages], [t('За 24 ч'), s.messagesLast24h], [t('Открытых жалоб'), s.openReports], [t('Файлов'), s.files], [t('Сеансов'), s.sessions]];
  pane.append(h('div', { class: 'stats' }, items.map(([l, v]) => h('div', { class: 'stat' }, h('b', { text: String(v) }), h('span', { text: l })))),
    h('div', { class: 'notice' }, icon('lock'), ' ', t('Содержимое сообщений, файлов и звонков зашифровано на устройствах — администрация его не видит.')),
    h('div', { class: 'hint', text: s.mailEnabled ? t('Почта настроена.') : t('Почта не настроена: письма не отправляются.') }));
}

// ---------- Пользователи ----------
async function viewUsers(pane) {
  let page = 1, request = 0;
  const q = h('input', { type: 'search', placeholder: t('Имя, ID или @username'), 'aria-label': t('Поиск пользователя') });
  const st = sel([['', t('Любой статус')], ['active', t('Активные')], ['pending', t('Не подтверждены')], ['suspended', t('Приостановлены')]]);
  const ro = sel([['', t('Любая роль')], ...['owner', 'administrator', 'moderator', 'support', 'observer', 'user'].map((r) => [r, roleLabel(r)])]);
  const table = h('div');
  const pager = h('div', { class: 'row' });
  const load = async () => {
    const sequence = ++request;
    const p = new URLSearchParams({ q: q.value.trim(), page, limit: 20 });
    if (st.value) p.set('status', st.value); if (ro.value) p.set('role', ro.value);
    const r = await A.get(`/admin/users?${p}`);
    if (sequence !== request || !pane.isConnected) return;
    if (!r.items.length && page>1) { page = Math.max(1,Math.ceil(r.total/r.limit)); return load(); }
    clear(table).append(h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['ID', t('Пользователь'), t('Роль'), t('Статус'), t('Регистрация'), t('Активность')].map((x) => h('th', { text: x })))),
      h('tbody', null, r.items.map((u) => h('tr', { class: 'click', tabindex: 0, onclick: () => openUser(u.id, load), onkeydown: (e) => e.key === 'Enter' && openUser(u.id, load) },
        h('td', { text: u.id }), h('td', null, h('b', { text: u.displayName }), h('div', { class: 'hint', text: '@' + u.username + (u.email ? ' · ' + u.email : '') })),
        h('td', { text: roleLabel(u.role) }), h('td', null, u.banned ? h('span', { class: 'chip bad', text: t('Заблокирован') }) : u.status === 'active' ? t('Активен') : u.status === 'pending' ? t('Не подтверждён') : u.status),
        h('td', { text: fmtDt(u.createdAt) }), h('td', { text: u.online ? t('в сети') : fmtDt(u.lastSeenAt) }))))));
    if (!r.items.length) table.append(h('div', { class: 'empty', text: t('Никого не найдено') }));
    const pages = Math.max(1, Math.ceil(r.total / r.limit));
    clear(pager).append(h('button', { class: 'btn small sec', disabled: page <= 1, onclick: () => { page--; load().catch(errToast); } }, '‹'), h('span', { class: 'hint', text: t('Стр. {p} из {n} · всего {total}', { p: page, n: pages, total: r.total }) }), h('button', { class: 'btn small sec', disabled: page >= pages, onclick: () => { page++; load().catch(errToast); } }, '›'));
  };
  let tm; const reload = () => { page = 1; load().catch(errToast); };
  q.addEventListener('input', () => { request++; clearTimeout(tm); tm = setTimeout(reload, 300); });
  st.onchange = ro.onchange = reload;
  pane.append(h('div', { class: 'row', style: 'flex-wrap:wrap' }, q, st, ro), table, pager);
  await load();
}

async function openUser(id, onChange) {
  const body = h('div', { class: 'stack' }, h('div', { class: 'spinner' }));
  const m = modal({ title: t('Профиль пользователя'), body, wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  async function draw() {
    const r = await A.get(`/admin/users/${id}`);
    const u = r.user;
    const reload = async () => { await draw(); await onChange?.(); };
    const act = (fn, ok) => async () => { try { await fn(); if (ok) toast(ok); if (body.isConnected) await reload(); } catch (e) { errToast(e); } };
    clear(body);
    body.append(
      h('div', null, h('div', { style: 'font-size:1.2em;font-weight:700', text: u.displayName }), h('div', { class: 'hint', text: `ID ${u.id} · @${u.username}${u.email ? ' · ' + u.email : ''}` })),
      h('div', { class: 'kv' },
        [[t('Роль'), roleLabel(u.role)], [t('Статус'), ({ active: t('Активен'), pending: t('Не подтверждён'), suspended: t('Приостановлен') }[u.status] || u.status)], [t('Регистрация'), fmtDt(u.createdAt)], [t('Последняя активность'), u.online ? t('в сети') : fmtDt(u.lastSeenAt)], [t('Язык'), ({ ru: 'Русский', uk: 'Українська', en: 'English' }[u.lang] || u.lang)], [t('2FA'), u.twoFactor ? t('Да') : t('Нет')], [t('Email подтверждён'), u.emailVerified ? t('Да') : t('Нет')], [t('Активных сеансов'), r.sessionCount]]
          .map(([k, v]) => h('div', null, h('span', { class: 'hint', text: k + ': ' }), String(v)))));
    // действующие ограничения
    const actives = ['ban', 'mute', 'spam'].map((k) => r.active[k]).filter(Boolean);
    if (actives.some(s => (s.reason || '').startsWith('Карантин до проверки электронной почты'))) body.append(h('div', { class: 'banner bad', text: '🔒 Аккаунт на карантине · Административные ограничения до проверки email' }));
    body.append(h('h3', { text: t('Действующие ограничения') }));
    if (!actives.length) body.append(h('div', { class: 'hint', text: t('Нет') }));
    for (const s of actives) body.append(h('div', { class: 'setrow' }, h('div', null, h('b', { text: sanctionKind(s.kind) }), ' ', h('span', { class: 'hint', text: s.expiresAt ? t('до {date}', { date: fmtDt(s.expiresAt) }) : t('бессрочно') }), h('div', { text: s.reason })),
      can(S.me, 'users.sanction_revoke') ? h('button', { class: 'btn small sec', onclick: () => revokeDialog(s.id, reload) }, t('Снять')) : null));
    // выдача наказания
    const kinds = [['warn', 'users.warn'], ['mute', 'users.mute'], ['spam', 'users.spamblock'], ['ban', 'users.block']].filter(([, p]) => can(S.me, p)).map(([k]) => [k, sanctionKind(k)]);
    const target = u.role;
    const order = ['user','observer','support','moderator','administrator','owner'];
    const lower = u.id !== S.me.id && order.includes(target) && order.indexOf(target) < order.indexOf(S.me.role);
    if(r.access?.rules.length){
      const labels={ip:'IP',device:t('Устройство'),phone:t('Телефон')};
      for(const rule of r.access.rules) body.append(h('div',{class:'notice',text:labels[rule.kind]+' · '+t('до {date}',{date:fmtDt(rule.until_at)})}));
    }
    if (kinds.length && lower) {
      const kind = sel(kinds);
      const dur = sel(DURATIONS.filter((d) => d !== 'permanent' || can(S.me, 'sanctions.permanent')).map((d) => [d, durationLabel(d)]), '24h');
      const reason = h('input', { maxlength: 300, placeholder: t('Причина (обязательно, её увидит пользователь)') });
      const access=r.access||{};
      const coverage=t('Аккаунт и все известные браузеры')+(access.device!=null?' ('+access.device+')':'');
      const scopes=[['account',coverage]];
      if(access.ip) scopes.push([access.device?'both':'ip',t('Дополнительно заблокировать IP')]);
      if(access.phone) scopes.push(['phone',t('Дополнительно заблокировать номер')]);
      if(access.ip && access.phone) scopes.push(['all',t('Дополнительно заблокировать IP и номер')]);
      const scope=sel(scopes,'account');
      scope.setAttribute('aria-label',t('Область блокировки'));
      const risk=t('Блокировка по IP затронет всех пользователей общей сети на срок до суток. Для браузеров и подтверждённого номера предел составляет 90 дней.');
      const warning=t('Бан затронет все сохранённые браузеры на срок до 90 дней. На общем устройстве другие пользователи тоже могут потерять доступ.');
      const extra=h('div',{class:'stack'},h('b',{text:coverage}),scopes.length>1?scope:null,
        h('div',{class:'hint',text:warning}));
      kind.onchange = () => { dur.disabled = kind.value === 'warn'; extra.hidden=kind.value!=='ban'; };
      kind.onchange();
      body.append(h('h3', { text: t('Выдать наказание') }), h('div', { class: 'row', style: 'flex-wrap:wrap' }, kind, dur, reason,extra,
        h('button', { class: 'btn small danger', onclick: act(async () => {
          const body={kind:kind.value,duration:dur.value,reason:reason.value,scope:kind.value==='ban'?scope.value:'account'};
          if(body.scope!=='account'){
            const auth=await reauthBox(t('Подтвердите блокировку'),u.username+' · '+coverage+'. '+scope.selectedOptions[0].text+'. '+risk,{danger:true});
            if(!auth) return;
            body.password=auth.password;
          } else if(body.kind==='ban' && !await confirmBox(t('Подтвердите блокировку'),
            '@'+u.username+' · '+durationLabel(body.duration)+' · '+coverage+'. '+warning,{danger:true})) return;
          const result=await A.post(`/admin/users/${id}/sanction`,body);
          toast(t('Наказание выдано')+(body.kind==='ban'?' · '+t('Браузеров под ограничением')+' '+result.deviceCount:''));
        }) }, t('Выдать'))));
    } else if (u.role !== 'user') body.append(h('div', { class: 'hint', text: t('Сотрудников с равными или более высокими правами наказывать нельзя.') + ` (${roleLabel(target)})` }));
    // действия
    const row = h('div', { class: 'row', style: 'flex-wrap:wrap' });
    if (can(S.me, 'users.sessions_kill') && lower) row.append(h('button', { class: 'btn small sec', onclick: act(async () => { if (await confirmBox(t('Завершить все сеансы?'), t('Пользователь будет разлогинен на всех устройствах.'), { ok: t('Завершить') })) await A.post(`/admin/users/${id}/logout-all`); }, '') }, t('Завершить все сеансы')));
    if (can(S.me, 'settings.manage') && lower) row.append(h('button', { class: 'btn small sec', onclick: async () => { try { const l = await A.post(`/admin/users/${id}/reset-link`); modal({ title: t('Ссылка для сброса пароля'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Действует {n} мин. Передайте пользователю по защищённому каналу.', { n: l.expiresInMinutes }) }), h('input', { readOnly: true, value: l.link, onfocus: (e) => e.target.select() })), actions: [{ label: t('Закрыть'), kind: 'sec' }] }); } catch (e) { errToast(e); } } }, t('Ссылка сброса пароля')));
    if (can(S.me, 'users.block') && can(S.me, 'sanctions.permanent') && lower) row.append(h('button', { class: 'btn small danger', onclick: act(async () => { const ra = await reauthBox(t('Удалить аккаунт?'), t('Аккаунт будет удалён без возможности восстановления.'), { danger: true, ok: t('Удалить'), reason: true }); if (ra) { await A.del(`/admin/users/${id}`, ra); m.close(); await onChange?.(); } }, '') }, t('Удалить аккаунт')));
    if (can(S.me, 'roles.assign') && u.id !== S.me.id && u.role !== 'owner') {
      const rs = sel(['administrator', 'moderator', 'support', 'observer', 'user'].map((x) => [x, roleLabel(x)]), u.role);
      row.append(rs, h('button', { class: 'btn small', onclick: act(async () => { const ra = await reauthBox(t('Изменить роль?'), `${t('Новая роль')}: ${roleLabel(rs.value)}`); if (ra) { await A.post(`/admin/users/${id}/role`, { role: rs.value, password: ra.password }); toast(t('Роль изменена')); } }, '') }, t('Назначить роль')));
    }
    if (can(S.me, 'users.view')) row.append(h('button', { class: 'btn small sec', onclick: async () => {
      try {
        const a = await A.get(`/admin/users/${id}/activity`);
        modal({ title: t('Активность и действия над аккаунтом'), wide: true, body: h('div', { class: 'stack' },
          h('h3', { text: t('Административно значимые действия') }),
          a.admin.length ? h('div', { class: 'rows' }, a.admin.map((x) => h('div', { class: 'row sp' }, h('span', { text: `${evLabel(x.event)}${x.by ? ` · #${x.by}` : ''}${x.reason ? ` — ${x.reason}` : ''}` }), h('span', { class: 'hint', text: fmtDt(x.at) })))) : h('div', { class: 'hint', text: t('Действий нет.') }),
          h('h3', { text: t('Последние события аккаунта') }),
          a.events.length ? h('div', { class: 'rows' }, a.events.map((x) => h('div', { class: 'row sp' }, h('span', { text: x.summary || x.type }), h('span', { class: 'hint', text: fmtDt(x.at) })))) : h('div', { class: 'hint', text: t('Событий нет.') }),
          h('div', { class: 'hint', text: t('Содержимое переписки недоступно администрации.') })), actions: [{ label: t('Закрыть'), kind: 'sec' }] });
      } catch (e) { errToast(e); }
    } }, t('Активность')));
    if (row.firstChild) body.append(h('h3', { text: t('Действия') }), row);
    // история
    body.append(h('h3', { text: t('История наказаний') }));
    if (!r.history.length) body.append(h('div', { class: 'hint', text: t('Наказаний не было') }));
    else body.append(h('table', { class: 'tbl' }, h('thead', null, h('tr', null, [t('Дата'), t('Тип'), t('Причина'), t('Кто'), t('Статус')].map((x) => h('th', { text: x })))),
      h('tbody', null, r.history.map((s) => h('tr', null, h('td', { text: fmtDt(s.createdAt) }), h('td', { text: sanctionKind(s.kind) }), h('td', { text: s.reason }), h('td', { text: s.by === 'auto' ? t('автоматически') : s.by || '—' }),
        h('td', { text: s.revokedAt ? t('снято: {why}', { why: s.revokeReason || '' }) : s.expiresAt && Date.parse(s.expiresAt) < Date.now() ? t('истекло') : s.expiresAt ? t('до {date}', { date: fmtDt(s.expiresAt) }) : t('бессрочно') }))))));
    if (r.reports.length) body.append(h('h3', { text: t('Жалобы на пользователя') }), h('div', { class: 'stack' }, r.reports.map((x) => h('div', { class: 'hint', text: `№${x.id} · ${reportCategory(x.category)} · ${reportStatus(x.status)} · ${fmtDt(x.createdAt)}` }))));
    if (r.sessions) body.append(h('h3', { text: t('Сеансы (IP и устройства)') }), h('table', { class: 'tbl' }, h('tbody', null, r.sessions.map((s) => h('tr', null, h('td', { text: (s.userAgent || '').slice(0, 60) }), h('td', { text: (s.ip === 'ip-removed' ? t('IP удалён') : (s.ip || '')) }), h('td', { text: fmtDt(s.lastUsedAt) }))))));
  }
  try { await draw(); } catch (e) { clear(body).append(h('div', { class: 'err', text: e.message })); }
}
function revokeDialog(sid, done) {
  const why = h('input', { maxlength: 300, placeholder: t('Причина отмены') });
  modal({ title: t('Снять наказание'), body: why, actions: [{ label: t('Отмена'), kind: 'sec' }, { label: t('Снять'), onClick: async () => { try { await A.post(`/admin/sanctions/${sid}/revoke`, { reason: why.value }); toast(t('Наказание снято')); await done(); } catch (e) { errToast(e); return false; } } }] });
}

// ---------- Жалобы и обращения ----------
async function viewReports(pane,filter) {
  const st = sel([['', t('Любой статус')], ['open',t('Открытые')], ...REPORT_STATUSES.map((s) => [s, reportStatus(s)])],filter?'open':'');
  const cat = sel([['', t('Любая категория')], ...REPORT_CATEGORIES.map((s) => [s, reportCategory(s)])],filter);
  const asg = sel([['', t('Все')], ['me', t('Назначены мне')], ['none', t('Без ответственного')]]);
  const list = h('div', { class: 'stack' });
  const load = async () => {
    const p = new URLSearchParams(); if (st.value) p.set('status', st.value); if (cat.value) p.set('category', cat.value); if (asg.value) p.set('assigned', asg.value);
    const { items } = await A.get(`/admin/reports?${p}`);
    clear(list);
    if (!items.length) list.append(h('div', { class: 'empty', text: t('Обращений нет') }));
    for (const r of items) list.append(h('button', { class: 'newscard', type: 'button', onclick: () => openReport(r.id, load) },
      h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, h('b', { text: `№${r.id} · ${reportCategory(r.category)}` }), h('span', { class: `chip st-${r.status}`, text: reportStatus(r.status) }), r.assignee ? h('span', { class: 'chip', text: '→ ' + r.assignee }) : null),
      h('div', { class: 'hint', text: `${t('От')}: ${r.reporter || '—'}${r.reported ? ` · ${t('На')}: ${r.reported}` : ''} · ${fmtDt(r.createdAt)}` }), r.details ? h('div', { text: r.details.slice(0, 140) }) : null));
  };
  st.onchange = cat.onchange = asg.onchange = () => load().catch(errToast);
  pane.append(h('div', { class: 'row', style: 'flex-wrap:wrap' }, st, cat, asg), list);
  await load();
}
async function openReport(id, onChange) {
  const body = h('div', { class: 'stack' }, h('div', { class: 'spinner' }));
  modal({ title: `${t('Обращение')} №${id}`, body, wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  async function draw() {
    const { report: r, events, sanctions } = await A.get(`/admin/reports/${id}`);
    const reload = async () => { await draw(); await onChange?.(); };
    const act = (fn, ok) => async () => { try { await fn(); if (ok) toast(ok); await reload(); } catch (e) { errToast(e); } };
    clear(body).append(
      h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, h('b', { text: reportCategory(r.category) }), h('span', { class: `chip st-${r.status}`, text: reportStatus(r.status) }), r.assignee ? h('span', { class: 'chip', text: t('Ответственный: {name}', { name: r.assignee }) }) : h('span', { class: 'chip', text: t('Не назначено') })),
      h('div', { class: 'hint', text: `${t('От')}: ${r.reporter || '—'} (ID ${r.reporterId ?? '—'})${r.reportedId ? ` · ${t('На')}: ${r.reported || '—'} (ID ${r.reportedId})` : ''} · ${fmtDt(r.createdAt)}` }),
      r.details ? h('p', { style: 'white-space:pre-wrap', text: r.details }) : null,
      r.excerpt ? h('div', { class: 'notice warn' }, h('b', { text: t('Цитата, приложенная автором жалобы:') }), h('div', { style: 'white-space:pre-wrap', text: r.excerpt }), h('div', { class: 'hint', text: t('Переписка зашифрована: администрация не может проверить подлинность цитаты. Это материал, который автор предоставил добровольно.') })) : h('div', { class: 'hint', text: t('Автор не приложил текст сообщений. Переписка зашифрована и недоступна администрации.') }),
      r.reportedId && can(S.me, 'users.view') ? h('button', { class: 'btn small sec', onclick: () => openUser(r.reportedId, reload) }, icon('user'), ' ', t('Профиль нарушителя')) : null);
    if(r.linkedAccess) body.append(h('div',{class:'notice',text:t('Общая сеть или устройство. Владелец может вернуть доступ только автору апелляции, сохранив исходный бан.')}));
    if (r.category === 'appeal' && r.reporterId && can(S.me, 'users.view')) body.append(h('button', { class: 'btn small sec', onclick: () => openUser(r.reporterId, reload) }, icon('user'), ' ', t('Профиль автора')));
    if (sanctions.length) body.append(h('h3', { text: t('Наказания нарушителя') }), ...sanctions.map((s) => h('div', { class: 'hint', text: `${sanctionKind(s.kind)} · ${s.reason} · ${fmtDt(s.createdAt)}${s.revokedAt ? ' · ' + t('снято') : ''}` })));
    body.append(h('h3', { text: t('История') }), ...events.map((e) => h('div', { class: `ev ${e.kind === 'reply_internal' || e.kind === 'note' ? 'internal' : ''}` }, h('div', { class: 'hint', text: `${fmtDt(e.at)} · ${e.actor || '—'}${e.actorRole ? ' (' + roleLabel(e.actorRole) + ')' : ''} · ${evKind(e.kind)}` }), e.note ? h('div', { style: 'white-space:pre-wrap', text: e.note }) : null)));
    const closed = ['resolved', 'dismissed'].includes(r.status);
    const ctl = h('div', { class: 'stack' });
    if (can(S.me, 'reports.assign')) {
      const row = h('div', { class: 'row', style: 'flex-wrap:wrap' }, h('button', { class: 'btn small sec', onclick: act(() => A.post(`/admin/reports/${id}/assign`, { userId: S.me.id }), t('Назначено')) }, t('Взять себе')));
      if (can(S.me, 'roles.assign')) {
        const staff = (await A.get('/admin/staff')).items;
        const s = sel(staff.map((x) => [String(x.id), `${x.displayName} (${roleLabel(x.role)})`]), String(r.assignedTo ?? ''));
        row.append(s, h('button', { class: 'btn small sec', onclick: act(() => A.post(`/admin/reports/${id}/assign`, { userId: Number(s.value) }), t('Назначено')) }, t('Назначить')));
      }
      ctl.append(row);
    }
    if (can(S.me, 'reports.reply')) {
      const txt = h('textarea', { rows: 2, maxlength: 1000, placeholder: t('Ответ автору обращения или заметка для сотрудников') });
      const internal = h('input', { type: 'checkbox' });
      ctl.append(txt, h('label', { class: 'row' }, internal, h('span', { text: t('Внутренняя заметка (автор не увидит)') })),
        h('div', { class: 'row', style: 'flex-wrap:wrap' },
          h('button', { class: 'btn small', onclick: act(async () => { await A.post(`/admin/reports/${id}/reply`, { note: txt.value, internal: internal.checked }); }, t('Отправлено')) }, t('Отправить')),
          closed ? null : h('button', { class: 'btn small sec', onclick: act(async () => { await A.post(`/admin/reports/${id}/request-evidence`, { note: txt.value }); }, t('Материалы запрошены')) }, t('Запросить доказательства'))));
    }
    const perm = r.category === 'appeal' ? 'appeals.handle' : 'reports.handle';
    if (can(S.me, perm)) {
      const status = sel(REPORT_STATUSES.map((s) => [s, reportStatus(s)]), r.status);
      const note = h('input', { maxlength: 500, placeholder: t('Решение / комментарий (увидит автор)') });
      const rev = h('input', { type: 'checkbox' });
      rev.onchange=()=>{if(rev.checked) status.value='resolved';};
      status.onchange=()=>{if(status.value!=='resolved') rev.checked=false;};
      ctl.append(h('h3', { text: t('Решение') }), h('div', { class: 'row', style: 'flex-wrap:wrap' }, status, note),
        r.category === 'appeal' && r.sanctionId && (!r.linkedAccess||S.me.role==='owner') && can(S.me, 'users.sanction_revoke') ? h('label', { class: 'row' }, rev, h('span', { text: r.linkedAccess?t('Вернуть доступ автору'):t('Удовлетворить: снять оспариваемое наказание') })) : null,
        h('button', { class: 'btn small', onclick: act(async () => { await A.post(`/admin/reports/${id}/status`, { status: status.value, note: note.value, revoke: rev.checked }); }, t('Статус обновлён')) }, t('Сохранить решение')));
    }
    body.append(ctl);
  }
  try { await draw(); } catch (e) { clear(body).append(h('div', { class: 'err', text: e.message })); }
}
const evKind = (k) => ({ created: t('создано'), reply: t('ответ автору'), reply_internal: t('внутренняя заметка'), note: t('заметка'), evidence_request: t('запрос материалов'), evidence: t('материалы от автора'), assigned: t('назначено') }[k] || (k.startsWith('status:') ? reportStatus(k.slice(7)) : k));

// ---------- Новости ----------
async function viewNews(pane) {
  const list = h('div', { class: 'stack' });
  const load = async () => {
    const { items } = await A.get('/admin/news');
    clear(list);
    if (!items.length) list.append(h('div', { class: 'empty', text: t('Публикаций пока нет') }));
    for (const p of items) list.append(h('button', { class: 'newscard', type: 'button', onclick: () => editNews(p, load) },
      h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, p.pinned ? icon('pin') : null, h('span', { class: `chip cat-${p.category}`, text: newsCategory(p.category) }), h('span', { class: `chip st-${p.state}`, text: { draft: t('Черновик'), scheduled: t('Запланировано'), published: t('Опубликовано') }[p.state] }), p.important ? h('span', { class: 'chip bad', text: t('Объявление') }) : null, h('span', { class: 'hint', text: fmtDt(p.publishAt || p.createdAt) })),
      h('b', { text: p.title }), h('div', { class: 'hint', text: p.excerpt })));
  };
  pane.append(h('button', { class: 'btn small', onclick: () => editNews(null, load) }, icon('plus'), ' ', t('Новая публикация')), list);
  await load();
}
function editNews(p, done) {
  const title = h('input', { maxlength: 140, value: p?.title || '' });
  const text = h('textarea', { rows: 8, maxlength: 10000 }); text.value = p?.body || '';
  const cat = sel(NEWS_CATEGORIES.map((c) => [c, newsCategory(c)]), p?.category || 'news');
  const status = sel([['draft', t('Черновик')], ['published', t('Опубликовать')]], p?.status || 'draft');
  const at = h('input', { type: 'datetime-local', value: toLocalInput(p?.publishAt) });
  const pinned = h('input', { type: 'checkbox', checked: !!p?.pinned });
  const important = h('input', { type: 'checkbox', checked: !!p?.important });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr' });
  const img = h('div', { class: 'row' });
  let cur = p;
  const drawImg = () => clear(img).append(cur?.imageUrl ? h('img', { src: cur.imageUrl, alt: '', style: 'max-height:90px;border-radius:8px' }) : h('span', { class: 'hint', text: t('Без изображения') }),
    cur ? h('button', { class: 'btn small sec', type: 'button', onclick: () => file.click() }, t('Загрузить изображение')) : h('span', { class: 'hint', text: t('Изображение можно добавить после первого сохранения.') }),
    cur?.imageUrl ? h('button', { class: 'btn small ghost', type: 'button', onclick: async () => { try { await A.del(`/admin/news/${cur.id}/image`); cur = { ...cur, imageUrl: null }; drawImg(); } catch (e) { errToast(e); } } }, t('Убрать')) : null);
  file.onchange = async () => {
    const f = file.files[0]; if (!f || !cur) return;
    try { const r = await A.upload(`/admin/news/${cur.id}/image`, await fileToBytes(f), 'PUT'); cur = r.post; drawImg(); toast(t('Изображение загружено')); } catch (e) { errToast(e); }
    file.value = '';
  };
  drawImg();
  const save = async () => {
    const payload = { title: title.value, body: text.value, category: cat.value, status: status.value, pinned: pinned.checked, important: important.checked, publishAt: fromLocalInput(at.value) };
    const r = cur ? await A.put(`/admin/news/${cur.id}`, payload) : await A.post('/admin/news', payload);
    cur = r.post; toast(t('Сохранено')); await done();
    return cur;
  };
  const body = h('div', { class: 'stack' }, field(t('Заголовок'), title), field(t('Текст'), text), h('div', { class: 'row', style: 'flex-wrap:wrap' }, field(t('Категория'), cat), field(t('Статус'), status), field(t('Дата публикации (необязательно, для планирования)'), at)),
    h('label', { class: 'row' }, pinned, h('span', { text: t('Закрепить вверху') })), h('label', { class: 'row' }, important, h('span', { text: t('Важное объявление: уведомить всех пользователей') })), img, file);
  const acts = [{ label: t('Закрыть'), kind: 'sec' }];
  if (p) acts.unshift({ label: t('Удалить'), kind: 'danger', onClick: async () => { if (!(await confirmBox(t('Удалить публикацию?'), '', { danger: true, ok: t('Удалить') }))) return false; try { await A.del(`/admin/news/${p.id}`); await done(); } catch (e) { errToast(e); return false; } } });
  acts.push({ label: t('Сохранить'), onClick: async () => { try { await save(); } catch (e) { errToast(e); } return false; } });
  modal({ title: p ? t('Редактирование публикации') : t('Новая публикация'), body, wide: true, actions: acts });
}

// ---------- Роли и права (только владелец) ----------
async function viewRoles(pane) {
  const { roles, perms, observerAllowed } = await A.get('/admin/roles');
  const labels = PERM_LABELS();
  const edit = ['administrator', 'moderator', 'support', 'observer'];
  const state = Object.fromEntries(edit.map((r) => [r, new Set(roles[r])]));
  const tbl = h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', { text: t('Право') }), edit.map((r) => h('th', { text: roleLabel(r) })))),
    h('tbody', null, perms.filter((p) => p !== 'roles.assign').map((p) => h('tr', null, h('td', { text: labels[p] || p }),
      edit.map((r) => h('td', null, h('input', { type: 'checkbox', checked: state[r].has(p), disabled:r==='observer' && !observerAllowed.includes(p), 'aria-label': `${roleLabel(r)}: ${labels[p] || p}`, onchange: (e) => { e.target.checked ? state[r].add(p) : state[r].delete(p); } })))))));
  const staffBox = h('div', { class: 'stack' });
  const drawStaff = async () => {
    const { items } = await A.get('/admin/staff');
    clear(staffBox).append(...items.map((u) => h('div', { class: 'setrow' }, h('div', null, h('b', { text: u.displayName }), h('span', { class: 'hint', text: ` @${u.username}` })), h('span', { class: 'chip', text: roleLabel(u.role) }))));
  };
  pane.append(h('div', { class: 'notice' }, t('Владелец имеет все права. Наблюдателю доступен только просмотр. Роль можно назначить в профиле пользователя.')), tbl,
    h('button', { class: 'btn', onclick: async () => { try { const ra = await reauthBox(t('Сохранить права ролей?'), t('Изменятся права всех сотрудников выбранных ролей.')); if (!ra) return; for (const r of edit) {
        const selected = [...state[r]];
        if (roles[r].length===selected.length && roles[r].every(p=>state[r].has(p))) continue;
        const saved = await A.put(`/admin/roles/${r}`, { perms:selected, password: ra.password });
        roles[r] = saved.perms;
      } toast(t('Права сохранены')); } catch (e) { errToast(e); } } }, t('Сохранить права')),
    h('h3', { text: t('Сотрудники') }), staffBox);
  await drawStaff();
}

// ---------- Журнал действий (только владелец) ----------
async function viewAudit(pane) {
  let page = 1;
  const ev = h('input', { placeholder: t('Событие (например, sanction_mute)'), 'aria-label': t('Событие') });
  const actor = h('input', { placeholder: t('ID исполнителя'), inputmode: 'numeric', size: 10 });
  const target = h('input', { placeholder: t('ID цели'), inputmode: 'numeric', size: 10 });
  const out = h('div'); const pager = h('div', { class: 'row' }); const verify = h('div', { class: 'hint' });
  const load = async () => {
    const p = new URLSearchParams({ page, limit: 50 }); if (ev.value) p.set('event', ev.value.trim()); if (actor.value) p.set('actor', actor.value.trim()); if (target.value) p.set('target', target.value.trim());
    const r = await A.get(`/admin/audit?${p}`);
    clear(out).append(h('table', { class: 'tbl' }, h('thead', null, h('tr', null, [t('Время'), t('Кто'), t('Действие'), t('Над кем / чем'), t('Было → стало'), t('Причина'), 'IP'].map((x) => h('th', { text: x })))),
      h('tbody', null, r.items.map((x) => h('tr', null, h('td', { text: fmtDt(x.at) }), h('td', { text: x.actorName ? `${x.actorName} (#${x.actor})` : x.actor ? '#' + x.actor : t('система') }), h('td', { title: x.event, text: evLabel(x.event) }), h('td', { text: x.target ?? '' }),
        h('td', { class: 'mono', text: [x.old, x.next].some((v) => v != null) ? `${x.old ?? '—'} → ${x.next ?? '—'}` : (x.meta || '') }), h('td', { text: x.reason || '' }), h('td', { text: x.ip === 'ip-removed' ? t('IP удалён') : (x.ip || '') }))))));
    const pages = Math.max(1, Math.ceil(r.total / r.limit));
    clear(pager).append(h('button', { class: 'btn small sec', disabled: page <= 1, onclick: () => { page--; load(); } }, '‹'), h('span', { class: 'hint', text: t('Стр. {p} из {n} · всего {total}', { p: page, n: pages, total: r.total }) }), h('button', { class: 'btn small sec', disabled: page >= pages, onclick: () => { page++; load(); } }, '›'));
  };
  const go = () => { page = 1; load().catch(errToast); };
  pane.append(h('div', { class: 'row', style: 'flex-wrap:wrap' }, ev, actor, target, h('button', { class: 'btn small', onclick: go }, t('Найти')),
    h('button', { class: 'btn small sec', onclick: async () => { try { const v = await A.get('/admin/audit/verify'); verify.textContent = v.ok ? t('Цепочка журнала цела: записей — {n}.', { n: v.count ?? '' }) : t('ВНИМАНИЕ: журнал изменён, нарушена запись №{id}.', { id: v.brokenAt ?? '?' }); verify.className = v.ok ? 'ok' : 'err'; } catch (e) { errToast(e); } } }, icon('shield'), ' ', t('Проверить целостность'))),
    verify, h('div', { class: 'hint', text: t('Журнал нельзя изменить или удалить через панель: записи связаны хеш-цепочкой, любая правка будет обнаружена.') }), out, pager);
  await load();
}

// ---------- Настройки (только владелец) ----------
async function viewSettings(pane) {
  const { settings } = await A.get('/admin/settings');
  const reg = sel([['1', t('Открыта')], ['0', t('Закрыта')]], settings.registration_enabled === '0' ? '0' : '1');
  const ann = h('input', { maxlength: 300, value: settings.announcement || '', placeholder: t('Текст объявления над входом (необязательно)') });
  const mail = h('input', { type: 'email', maxlength: 254, value: settings.contact_email || '', placeholder: 'privacy@example.com' });
  const oper = h('input', { maxlength: 120, value: settings.operator_name || '', placeholder: t('Имя или название владельца сервиса') });
  if(S.me.role==='owner') pane.append(h('a',{class:'btn sec',href:'/control'},'Управление сайтом · Адам Протект'));
  pane.append(field(t('Регистрация'), reg), field(t('Объявление'), ann),
    h('h3', { text: t('Политика конфиденциальности') }),
    h('div', { class: 'hint', text: t('Эти данные показываются пользователям в политике конфиденциальности: кто оператор данных и куда писать по вопросам персональных данных и жалобам.') }),
    field(t('Контактный e-mail'), mail), field(t('Оператор данных'), oper),
    h('button', { class: 'btn', onclick: async () => { try { await A.put('/admin/settings', { registration_enabled: reg.value, announcement: ann.value, contact_email: mail.value, operator_name: oper.value }); toast(t('Сохранено')); } catch (e) { errToast(e); } } }, t('Сохранить')));
}
