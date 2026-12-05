// Админ-панель: статистика, пользователи, жалобы, журнал, настройки. Содержимое переписки здесь недоступно по построению (E2EE).
import { h, clear, modal, toast, confirmBox, fmtSize, debounce } from './ui.js';
import { t } from './i18n.js';
import * as A from './api.js';

export function openAdmin() {
  const body = h('div');
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const content = h('div');
  const m = modal({ title: t('Админ-панель'), body: h('div', null, tabsEl, content), wide: true });
  const tabs = { stats: t('Статистика'), users: t('Пользователи'), reports: t('Жалобы'), audit: t('Журнал'), settings: t('Настройки') };
  let cur = 'stats';
  const go = (k) => { cur = k; clear(tabsEl).append(...Object.entries(tabs).map(([id, l]) => h('button', { role: 'tab', 'aria-selected': String(id === cur), onclick: () => go(id) }, l))); clear(content); views[k](); };
  const fail = (e) => toast(e.message, { error: true });
  const dt = (s) => (s ? new Date(s).toLocaleString() : '—');

  const views = {
    async stats() {
      try {
        const s = await A.get('/admin/stats');
        const cell = (n, l) => h('div', { class: 'stat' }, h('b', { text: n }), h('span', { text: l }));
        content.append(h('div', { class: 'stats' }, cell(s.users, t('Пользователей')), cell(s.online, t('Онлайн')), cell(s.activeLast24h, t('Активны за 24 ч')), cell(s.messages, t('Сообщений (всего)')), cell(s.messagesLast24h, t('Сообщений за 24 ч')), cell(s.conversations, t('Чатов')), cell(s.groups, t('Групп')), cell(s.files, t('Файлов')), cell(fmtSize(s.fileBytes), t('Объём файлов')), cell(s.sessions, t('Сеансов')), cell(s.openReports, t('Открытых жалоб')), cell(s.suspended, t('Заблокировано'))),
          h('div', { class: 'notice', style: 'margin-top:14px', text: t(s.note) }),
          h('div', { class: 'hint', text: s.mailEnabled ? t('Почта настроена.') : t('Почта не настроена: ссылки для сброса пароля выдаются вручную.') }));
      } catch (e) { fail(e); }
    },
    async users() {
      const q = h('input', { class: 'input', type: 'search', placeholder: t('Поиск по имени или email'), 'aria-label': t('Поиск пользователей') });
      const tbl = h('div');
      content.append(q, h('div', { style: 'overflow:auto;margin-top:10px' }, tbl));
      const rowOf = (u) => {
        const resetLink = async () => {
          try {
            const r2 = await A.post(`/admin/users/${u.id}/reset-link`);
            modal({ title: t('Ссылка сброса пароля'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Передайте пользователю. Действует 60 минут, одноразовая.') }), h('input', { class: 'input mono', readOnly: true, value: r2.link, onfocus: (e) => e.target.select() })) });
          } catch (e) { fail(e); }
        };
        const susp = u.status === 'suspended';
        const buttons = h('div', { class: 'row', style: 'flex-wrap:wrap' },
          h('button', { class: 'btn small sec', onclick: () => act(susp ? t('Разблокировать') : t('Заблокировать'), () => A.post(`/admin/users/${u.id}/status`, { status: susp ? 'active' : 'suspended' })) }, susp ? t('Разблокировать') : t('Заблокировать')),
          h('button', { class: 'btn small sec', onclick: resetLink }, t('Сброс пароля')),
          h('button', { class: 'btn small sec', onclick: () => act(t('Завершить все сеансы'), () => A.post(`/admin/users/${u.id}/logout-all`)) }, t('Выйти везде')),
          h('button', { class: 'btn small sec', onclick: () => act(u.role === 'admin' ? t('Снять админа') : t('Сделать админом'), () => A.post(`/admin/users/${u.id}/role`, { role: u.role === 'admin' ? 'user' : 'admin' })) }, u.role === 'admin' ? t('Снять админа') : t('Админ')),
          h('button', { class: 'btn small danger', onclick: () => act(t('Удалить аккаунт'), () => A.del(`/admin/users/${u.id}`), true) }, t('Удалить')));
        return h('tr', null, h('td', { text: u.id }), h('td', { text: `${u.displayName} (@${u.username})` }), h('td', { text: u.email || '' }), h('td', { text: u.role }), h('td', { text: u.status + (u.online ? ' · online' : '') }), h('td', { text: dt(u.lastSeenAt) }), h('td', null, buttons));
      };
      const load = async () => {
        try {
          const r = await A.get(`/admin/users?q=${encodeURIComponent(q.value)}`);
          const head = h('thead', null, h('tr', null, ...['ID', t('Имя'), 'Email', t('Роль'), t('Статус'), t('Был(а)'), ''].map((x) => h('th', { text: x }))));
          clear(tbl).append(h('table', { class: 'tbl' }, head, h('tbody', null, r.items.map(rowOf))), h('div', { class: 'hint', text: t('Всего: {n}', { n: r.total }) }));
        } catch (e) { fail(e); }
      };
      async function act(label, fn, danger) { if (!(await confirmBox(label + '?', '', { danger: !!danger }))) return; try { await fn(); toast(t('Готово')); load(); } catch (e) { fail(e); } }
      q.addEventListener('input', debounce(load, 300)); load();
    },
    async reports() {
      const status = h('select', { class: 'input', 'aria-label': t('Статус жалоб') }, [['open', t('Открытые')], ['resolved', t('Решённые')], ['dismissed', t('Отклонённые')]].map(([v, l]) => h('option', { value: v, text: l })));
      const list = h('div', { class: 'stack', style: 'margin-top:10px' });
      content.append(status, list);
      const load = async () => {
        try {
          const { items } = await A.get(`/admin/reports?status=${status.value}`);
          clear(list);
          if (!items.length) list.append(h('div', { class: 'empty', text: t('Жалоб нет') }));
          for (const r of items) list.append(h('div', { class: 'notice' }, h('div', null, h('b', { text: `#${r.id} · ${r.reason}` }), ` · @${r.reporter || '?'} → @${r.reported || '?'} · ${dt(r.createdAt)}`), r.details ? h('div', { text: r.details }) : null,
            r.excerpt ? h('div', { class: 'hint' }, t('Цитата от автора жалобы (не проверена, переписка зашифрована): '), h('i', { text: '«' + r.excerpt + '»' })) : null,
            status.value === 'open' ? h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'btn small', onclick: () => close(r.id, 'resolved') }, t('Решено')), h('button', { class: 'btn small sec', onclick: () => close(r.id, 'dismissed') }, t('Отклонить'))) : null));
        } catch (e) { fail(e); }
      };
      async function close(id, st) { const note = prompt(t('Заметка (необязательно)')) ?? ''; try { await A.post(`/admin/reports/${id}`, { status: st, note }); load(); } catch (e) { fail(e); } }
      status.addEventListener('change', load); load();
    },
    async audit() {
      try {
        const { items } = await A.get('/admin/audit');
        content.append(h('div', { style: 'overflow:auto' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ...[t('Время'), t('Событие'), t('Кто'), t('Цель'), 'IP'].map((x) => h('th', { text: x })))), h('tbody', null, items.map((e) => h('tr', null, h('td', { text: dt(e.at) }), h('td', { text: e.event }), h('td', { text: e.actor ?? '' }), h('td', { text: e.target ?? '' }), h('td', { text: e.ip ?? '' })))))));
      } catch (e) { fail(e); }
    },
    async settings() {
      try {
        const { settings } = await A.get('/admin/settings');
        const reg = h('input', { type: 'checkbox', checked: settings.registration_enabled === '1' });
        const ann = h('textarea', { class: 'input', rows: 2, maxlength: 300 }); ann.value = settings.announcement;
        content.append(h('div', { class: 'stack' }, h('label', { class: 'row' }, reg, t('Регистрация новых пользователей открыта')), h('label', { class: 'field' }, h('span', { text: t('Объявление для всех пользователей') }), ann),
          h('button', { class: 'btn', onclick: async () => { try { await A.put('/admin/settings', { registration_enabled: reg.checked ? '1' : '0', announcement: ann.value }); toast(t('Сохранено')); } catch (e) { fail(e); } } }, t('Сохранить'))));
      } catch (e) { fail(e); }
    },
  };
  go('stats');
  return m;
}
