// ADMIN PANEL 2.0: главная панель, журнал событий, мониторинг звонков и системы, оповещения.
// Здесь нет и не может быть содержимого переписки и звонков: сервер хранит только шифртекст и счётчики.
// Метрики, которых у Render/Neon нет для процесса, показываются как «Недоступно» — мы их не выдумываем.
import { h, clear, icon, modal, toast, reauthBox } from './ui.js';
import { t, tr } from './i18n.js';
import { S } from './state.js';
import * as A from './api.js';
import { can, fmtDt } from './labels.js';

const errToast = (e) => toast(e.message, { error: true });
const NA = () => t('Недоступно');
const val = (v, suffix = '') => (v == null ? NA() : `${v}${suffix}`);
const sel = (opts, value = '') => h('select', null, opts.map(([v, l]) => h('option', { value: v, selected: v === value, text: l })));
const uptime = (s) => { const d = Math.floor(s / 86400); const hh = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60); return d ? `${d} ${t('д.')} ${hh} ${t('ч.')}` : hh ? `${hh} ${t('ч.')} ${m} ${t('мин.')}` : `${m} ${t('мин.')}`; };
const bytes = (n) => (n == null ? NA() : n > 1048576 ? `${(n / 1048576).toFixed(1)} ${t('МБ')}` : `${Math.round(n / 1024)} ${t('КБ')}`);

const LEVEL = () => ({ info: t('Инфо'), warning: t('Предупреждение'), error: t('Ошибка'), critical: t('Критический') });
const ALERT_LEVEL = () => ({ info: t('Информационное'), warning: t('Предупреждение'), critical: t('Критическое') });
const RESULT = () => ({ ok: t('Успешно'), fail: t('Неудача'), denied: t('Отказано'), error: t('Ошибка') });
const badge = (level, text) => h('span', { class: `lvl lvl-${level}`, text });

const eventTitle = (e) => {
  const names = {
    'audit:admin_chess_recheck':t('Повторная проверка партии'),
    'audit:admin_game_review':t('Решение по шахматной партии'),
    'audit:admin_reauth_failed': t('Неудачная повторная авторизация администратора'),
    'audit:admin_delete_user': t('Аккаунт удалён администратором'),
    'audit:login_failed': t('Неудачный вход'),
    'audit:register': t('Регистрация'),
    unauthorized: t('Отказано в доступе'),
    api_error: t('Ошибка API'),
    db_error: t('Ошибка базы данных'),
    call_error: t('Ошибка звонка'),
    logs_access: t('Просмотр журнала')
  };
  return Object.hasOwn(names, e.type) ? names[e.type] : e.summary || e.type;
};
const stat = (label, value, cls = '') => h('div', { class: `stat ${cls}` }, h('b', { text: String(value ?? NA()) }), h('span', { text: label }));
const stats = (items) => h('div', { class: 'stats' }, items.map(([l, v, c]) => stat(l, v, c)));
const panelOk = (ok) => h('span', { class: ok ? 'pill ok' : 'pill bad', text: ok ? t('Работает') : t('Проблема') });

// ---------- Главная панель ----------
export async function viewDashboard(pane) {
  const d = await A.get('/admin/dashboard');
  const al = d.alerts || { info: 0, warning: 0, critical: 0 };
  const items = [
    [t('Пользователей'), d.users], [t('Активных за 24 ч'), d.activeUsers24h], [t('Новых за сутки'), d.registrations24h], [t('Новых за неделю'), d.registrations7d],
    [t('Активных сеансов'), d.sessions], [t('Сейчас в сети'), d.onlineNow], [t('Звонков всего'), d.calls.total], [t('Звонков за сутки'), d.calls.last24h],
    [t('Идут сейчас'), d.calls.live.total], [t('Ошибок за сутки'), val(d.errors24h), d.errors24h > 0 ? 'warn' : ''],
    [t('Оповещений (критических)'), al.critical, al.critical ? 'bad' : ''], [t('Оповещений (предупреждений)'), al.warning, al.warning ? 'warn' : ''],
  ];
  pane.append(stats(items));
  if (d.health) {
    pane.append(h('h3', { text: t('Состояние') }), h('div', { class: 'rows' },
      h('div', { class: 'row sp' }, h('span', { text: t('Сервер') }), h('span', null, panelOk(d.health.server), ' ', h('span', { class: 'hint', text: uptime(d.health.uptimeSec) }))),
      h('div', { class: 'row sp' }, h('span', { text: d.health.databaseKind || NA() }), h('span', null, panelOk(d.health.database), ' ', h('span', { class: 'hint', text: val(d.health.databasePingMs, ' '+t('мс')) }))),
      h('div', { class: 'row sp' }, h('span', { text: 'WebSocket' }), h('span', null, h('span', { class: 'hint', text: val(d.health.websocket) + ' ' + t('соединений') })))));
  }
  if (d.security) {
    pane.append(h('h3', { text: t('Последние события безопасности') }),
      d.security.length ? h('div', { class: 'rows' }, d.security.map((e) => h('div', { class: 'row sp', style:'flex-wrap:wrap;gap:8px' }, h('span', {style:'min-width:0;overflow-wrap:anywhere'}, badge(e.level, LEVEL()[e.level] || e.level), ' ', eventTitle(e)), h('span', { class: 'hint', text: fmtDt(e.at) }))))
        : h('div', { class: 'hint', text: t('Событий пока нет.') }));
  }
  pane.append(h('div', { class: 'notice' }, icon('lock'), ' ', t('Содержимое сообщений, файлов и звонков зашифровано на устройствах — администрация его не видит и звонки прослушать не может.')));
}

// ---------- Журнал событий ----------
const downloadPost = async (path, body, fallbackName) => {
  const r = await fetch('/api' + path, { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'gamevault', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new A.ApiError(r.status, j); }
  const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(await r.blob());
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

export async function viewLogs(pane) {
  const types = await A.get('/admin/events/types');
  const q = h('input', { type: 'search', placeholder: t('Поиск по описанию или коду'), 'aria-label': t('Поиск по событиям') });
  const type = sel([['', t('Любой тип')], ...types.types.map((x) => [x.type, `${x.type} (${x.n})`])]);
  const level = sel([['', t('Любая важность')], ...types.levels.map((l) => [l, LEVEL()[l]])]);
  const result = sel([['', t('Любой результат')], ...Object.entries(RESULT())]);
  const user = h('input', { placeholder: t('ID пользователя'), inputmode: 'numeric', size: 10, 'aria-label': t('ID пользователя') });
  const ip = can(S.me, 'users.view_private') ? h('input', { placeholder: t('IP-адрес'), size: 14, 'aria-label': t('IP-адрес') }) : null;
  const from = h('input', { type: 'date', 'aria-label': t('С даты') });
  const to = h('input', { type: 'date', 'aria-label': t('По дату') });
  const list = h('div'); const more = h('div', { class: 'row' }); const info = h('div', { class: 'hint' });
  let next = null; let rows = []; let canIp = false;
  const params = (extra = {}) => {
    const p = {};
    if (q.value.trim()) p.q = q.value.trim(); if (type.value) p.type = type.value; if (level.value) p.level = level.value; if (result.value) p.result = result.value;
    if (user.value.trim()) p.user = user.value.trim(); if (ip?.value.trim()) p.ip = ip.value.trim();
    if (from.value) p.from = new Date(from.value + 'T00:00:00').toISOString();
    if (to.value) p.to = new Date(to.value + 'T23:59:59').toISOString();
    return { ...p, ...extra };
  };
  const draw = () => {
    clear(list).append(rows.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, [t('Время'), t('Важность'), t('Тип'), t('Результат'), t('Пользователь'), t('Описание')].map((x) => h('th', { text: x })))),
      h('tbody', null, rows.map((e) => h('tr', { class: 'click', tabindex: 0, onclick: () => openEvent(e.id), onkeydown: (k) => k.key === 'Enter' && openEvent(e.id) },
        h('td', { text: fmtDt(e.at) }), h('td', null, badge(e.level, LEVEL()[e.level] || e.level)), h('td', { class: 'mono', text: e.type }), h('td', { text: RESULT()[e.result] || e.result }),
        h('td', { text: e.userId ? `#${e.userId}` : e.adminId ? `${t('адм.')} #${e.adminId}` : '—' }), h('td', { text: e.summary || e.code || '' }))))) : h('div', { class: 'hint', text: t('Событий не найдено.') }));
    clear(more).append(next ? h('button', { class: 'btn small sec', onclick: () => load(true).catch(errToast) }, t('Загрузить ещё')) : '');
  };
  const load = async (append) => {
    const p = new URLSearchParams(params({ limit: 50, ...(append && next ? { before: next } : {}) }));
    const r = await A.get(`/admin/events?${p}`);
    canIp = r.canSeeIp; next = r.next; rows = append ? rows.concat(r.items) : r.items;
    info.textContent = t('Записей в журнале: {n} (лимит {m}). Загружено: {k}', { n: r.size.rows, m: r.size.maxRows, k: rows.length });
    draw();
  };
  const openEvent = async (id) => {
    try {
      const { event: e } = await A.get(`/admin/events/${id}`);
      const row = (l, v) => h('div', { class: 'row sp' }, h('span', { class: 'hint', text: l }), h('span', { class: 'mono', text: v == null || v === '' ? '—' : String(v) }));
      modal({ title: t('Событие #{id}', { id: e.id }), body: h('div', { class: 'stack' }, row('ID', e.eventId), row(t('Время (UTC)'), e.at), row(t('Тип'), e.type), row(t('Важность'), LEVEL()[e.level]), row(t('Результат'), RESULT()[e.result]),
        row(t('Код'), e.code), row(t('Пользователь'), e.userId), row(t('Администратор'), e.adminId), row(t('Устройство'), e.device), canIp ? row('IP', e.ip) : '', row(t('Связанный ID (сеанс/звонок)'), e.refId), row(t('Описание'), e.summary),
        h('div', { class: 'hint', text: t('Хеш записи: {h}', { h: String(e.hash).slice(0, 24) + '…' }) })), actions: [{ label: t('Закрыть'), kind: 'sec' }] });
    } catch (e) { errToast(e); }
  };
  const exportLogs = (format) => async () => {
    const ra = await reauthBox(t('Экспорт журнала'), t('Экспорт содержит данные пользователей. Факт экспорта записывается в журнал действий.'));
    if (!ra) return;
    try { await downloadPost('/admin/events/export', { format, filters: params(), password: ra.password }, `gamevault-events.${format}`); toast(t('Файл сформирован')); } catch (e) { errToast(e); }
  };
  const verify = h('div', { class: 'hint' });
  const go = () => load(false).catch(errToast);
  pane.append(
    h('div', { class: 'row', style: 'flex-wrap:wrap' }, q, type, level, result, user, ip, from, to, h('button', { class: 'btn small', onclick: go }, t('Найти'))),
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn small sec', onclick: async () => { try { const v = await A.get('/admin/events/verify'); verify.textContent = `${t('Журнал событий')}: ${v.events.ok ? t('цепочка цела') : t('НАРУШЕНА, запись #{n}', { n: v.events.brokenAt })} (${v.events.checked}). ${t('Журнал действий')}: ${v.audit.ok ? t('цепочка цела') : t('НАРУШЕНА, запись #{n}', { n: v.audit.brokenAt })} (${v.audit.checked}).`; } catch (e) { errToast(e); } } }, t('Проверить целостность')),
      can(S.me, 'logs.export') ? h('button', { class: 'btn small sec', onclick: exportLogs('csv') }, t('Экспорт CSV')) : '',
      can(S.me, 'logs.export') ? h('button', { class: 'btn small sec', onclick: exportLogs('json') }, t('Экспорт JSON')) : ''),
    verify, info, list, more,
    h('div', { class: 'hint', text: t('В журнал не попадают пароли, токены, ключи, тексты сообщений и содержимое звонков. IP-адреса сохраняются только для событий безопасности и через 90 дней необратимо удаляются. Записи нельзя изменить или удалить через панель; открытие и экспорт журнала тоже фиксируются.') }));
  await load(false);
}

// ---------- Мониторинг звонков ----------
export const CALL_CODES = () => ({
  MIC_PERMISSION_DENIED: t('Запрещён доступ к микрофону'), CAMERA_PERMISSION_DENIED: t('Запрещён доступ к камере'), DEVICE_NOT_FOUND: t('Устройство не найдено'), DEVICE_BUSY: t('Устройство занято другим приложением'),
  NETWORK_ERROR: t('Проблема с сетью'), SIGNALING_ERROR: t('Ошибка сигнализации'), ICE_CONNECTION_FAILED: t('Не удалось установить соединение (ICE)'), CALL_TIMEOUT: t('Нет ответа'), CALL_REJECTED: t('Отклонён'),
  UNSUPPORTED_BROWSER: t('Браузер не поддерживает звонки'), MEDIA_ERROR: t('Ошибка медиа'), MIC_NOT_WORKING: t('Микрофон не работает'),
  media_failed: t('Медиа не соединилось'), media_lost: t('Связь потеряна'), connect_timeout: t('Не соединилось за отведённое время'), connection_lost: t('Обрыв соединения'), hangup_before_connect: t('Завершён до соединения'), callee_media_error: t('У вызываемого не включился микрофон'),
});
export async function viewCallMon(pane) {
  const days = sel([['1', t('24 часа')], ['7', t('7 дней')], ['30', t('30 дней')]], '7');
  const out = h('div', { class: 'stack' });
  const load = async () => {
    const s = await A.get(`/admin/calls/stats?days=${days.value}`);
    clear(out).append(
      stats([[t('Идут сейчас'), s.live.active], [t('Звонят сейчас'), s.live.ringing], [t('Всего за период'), s.total], [t('Успешные'), s.successful], [t('Неудачные соединения'), s.failed, s.failed ? 'warn' : ''],
        [t('Пропущенные'), s.missed], [t('Отклонённые'), s.declined], [t('Успешность'), s.successRate == null ? NA() : `${s.successRate}%`],
        [t('Среднее время соединения'), s.avgConnectMs == null ? NA() : `${(s.avgConnectMs / 1000).toFixed(1)} ${t('с')}`], [t('Средняя длительность'), s.avgDurationSec == null ? NA() : `${s.avgDurationSec} ${t('с')}`]]),
      h('h3', { text: t('Частые причины ошибок') }),
      s.topFailures.length ? h('div', { class: 'rows' }, s.topFailures.map((f) => h('div', { class: 'row sp' }, h('span', { text: CALL_CODES()[f.code] || f.code }), h('b', { text: String(f.n) })))) : h('div', { class: 'hint', text: t('Ошибок за период нет.') }),
      h('div', { class: 'notice' }, icon('lock'), ' ', t('Звонки шифруются между устройствами и не записываются. У администраторов нет возможности их прослушать: здесь только счётчики и коды ошибок.')));
  };
  days.onchange = () => load().catch(errToast);
  pane.append(h('div', { class: 'row' }, h('span', { text: t('Период') }), days, h('button', { class: 'btn small sec', onclick: () => load().catch(errToast) }, t('Обновить'))), out);
  await load();
}

// ---------- Системный мониторинг ----------
export async function viewSystem(pane) {
  const out = h('div', { class: 'stack' });
  const marker = out;
  const draw = (s) => {
    const a5 = s.api.last5m; const a60 = s.api.last60m;
    clear(out).append(
      h('h3', { text: t('Сервер') }),
      stats([[t('Время работы'), uptime(s.server.uptimeSec)], [t('Память процесса'), `${s.memory.rssMb} ${t('МБ')}`], [t('Куча JS'), `${s.memory.heapUsedMb} / ${s.memory.heapTotalMb} ${t('МБ')}`],
        [t('Загрузка CPU процесса'), val(s.cpu.processPercent, '%')], [t('Нагрузка системы (1 мин)'), val(s.cpu.load1)], [t('Задержка цикла событий'), `${s.eventLoop.lagMs} ${t('мс')}`], [t('Версия Node'), s.server.node]]),
      h('h3', { text: 'WebSocket' }), stats([[t('Соединений'), s.websocket.connections], [t('Пользователей онлайн'), s.websocket.users]]),
      h('h3', { text: s.database.kind }),
      stats([[t('Состояние'), s.database.ok ? t('Работает') : t('Нет ответа'), s.database.ok ? '' : 'bad'], [t('Ответ сейчас'), val(s.database.pingMs, ' '+t('мс'))], [t('Средний ответ (10 мин)'), val(s.database.avgMs10m, ` ${t('мс')}`)],
        [t('Сбоев за 10 мин'), s.database.failures10m, s.database.failures10m ? 'warn' : ''], [t('Размер базы'), bytes(s.database.sizeBytes)], [t('Лимит плана'), bytes(s.database.limitBytes)]]),
      h('h3', { text: t('API') }),
      stats([[t('Запросов за 5 мин'), a5.requests], [t('Ошибок 5xx за 5 мин'), a5.errors5xx, a5.errors5xx ? 'warn' : ''], [t('Среднее время ответа (5 мин)'), val(a5.avgMs, ` ${t('мс')}`)], [t('Медленных (>1,5 с) за час'), a60.slow], [t('Отказов в доступе за час'), a60.denied]]),
      h('h3', { text: t('Недоступные метрики') }), h('div', { class: 'hint', text: `${s.unavailable.map(tr).join('; ')}. ${t('Их показывают только панели Render и Neon — мы не выдумываем значения.')}` }));
  };
  const load = async () => { draw(await A.get('/admin/system')); };
  pane.append(h('div', { class: 'row' }, h('button', { class: 'btn small sec', onclick: () => load().catch(errToast) }, t('Обновить')), h('span', { class: 'hint', text: t('Обновляется автоматически раз в 15 секунд') })), out);
  await load();
  const timer = setInterval(() => { if (!marker.isConnected) return clearInterval(timer); load().catch(() => {}); }, 15_000);
}

// ---------- Оповещения ----------
export async function viewAlerts(pane) {
  let all = false;
  const out = h('div', { class: 'stack' });
  const load = async () => {
    const r = await A.get(`/admin/alerts${all ? '?all=1' : ''}`);
    clear(out).append(r.items.length ? h('div', { class: 'rows' }, r.items.map((a) => h('div', { class: `alert-row lvl-b-${a.level}` },
      h('div', { class: 'row sp' }, h('span', null, badge(a.level === 'critical' ? 'critical' : a.level === 'warning' ? 'warning' : 'info', ALERT_LEVEL()[a.level]), ' ', h('b', { text: tr(a.message) })),
        a.ackedAt ? h('span', { class: 'hint', text: t('Обработано') }) : can(S.me, 'alerts.manage') ? h('button', { class: 'btn small sec', onclick: async () => { try { await A.post(`/admin/alerts/${a.id}/ack`); await load(); } catch (e) { errToast(e); } } }, t('Обработано')) : ''),
      h('div', { class: 'hint', text: `${fmtDt(a.createdAt)} · ${t('повторов')}: ${a.hits}${a.updatedAt !== a.createdAt ? ` · ${t('обновлено')} ${fmtDt(a.updatedAt)}` : ''}` })))) : h('div', { class: 'hint', text: all ? t('Оповещений не было.') : t('Открытых оповещений нет.') }));
  };
  pane.append(h('div', { class: 'row', style: 'flex-wrap:wrap' },
    h('label', { class: 'row' }, h('input', { type: 'checkbox', onchange: (e) => { all = e.target.checked; load().catch(errToast); } }), t('Показать и обработанные')),
    can(S.me, 'alerts.manage') ? h('button', { class: 'btn small sec', onclick: async () => { try { await A.post('/admin/alerts/check'); await load(); toast(t('Проверка выполнена')); } catch (e) { errToast(e); } } }, t('Проверить сейчас')) : ''),
    out, h('div', { class: 'hint', text: t('Правила: подбор паролей, подозрительные сеансы, массовые ошибки звонков, проблемы с базой данных и сервером, подозрительные действия администраторов, всплеск регистраций, переполнение журнала и хранилища. Проверка выполняется раз в минуту. Недоступность всего сервера нельзя обнаружить изнутри — для этого нужен внешний монитор доступности.') }));
  await load();
}
