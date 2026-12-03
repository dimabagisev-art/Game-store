import { h, icon, fmtDate, fmtDateTime, debounce } from '../dom.js';
import { api, qs } from '../api.js';
import { state, STORES } from '../state.js';
import { navigate } from '../router.js';
import { field, setBusy, showApiError, toast, confirmDialog, promptDialog, emptyState, errorState, pagination, breadcrumbs, safetyBadge, nextId } from '../ui.js';

const TABS = [
  ['overview', 'Обзор'],
  ['publishers', 'Заявки СМИ'],
  ['games', 'Игры'],
  ['news', 'Новости'],
  ['reviews', 'Отзывы'],
  ['users', 'Пользователи'],
];

function guard(path) {
  if (!state.user) return { redirect: '/login?next=' + encodeURIComponent(path) };
  if (state.user.role !== 'admin') {
    return { title: 'Нет доступа | GameVault', node: h('div', { class: 'container' }, h('div', { class: 'page-head' }), emptyState({ iconName: 'lock', title: 'Нет доступа', text: 'Этот раздел доступен только администраторам.', actions: [h('a', { class: 'btn btn-primary', href: '/' }, 'На главную')] })) };
  }
  return null;
}

const spinner = () => h('div', { class: 'boot' }, h('div', { class: 'spinner', role: 'status', 'aria-label': 'Загрузка' }));

function table(headers, rows) {
  return h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, headers.map((t) => h('th', null, t)))), h('tbody', null, rows)));
}

/** Постраничный список с поиском. load({q, page}) → { items, page, pages }; render(data, reload) → Node. */
function pagedPanel({ load, render, placeholder, extraBar }) {
  let q = '';
  let page = 1;
  let seq = 0;
  const body = h('div');
  const pager = h('div');
  async function run() {
    const mine = ++seq;
    body.replaceChildren(spinner());
    try {
      const data = await load({ q: q.trim(), page });
      if (mine !== seq) return;
      if (!data.items.length && data.total > 0 && page > 1) { page = data.pages; return run(); }
      body.replaceChildren(render(data, run));
      pager.replaceChildren(data.pages ? pagination({ page: data.page, pages: data.pages, onPage: (p) => { page = p; run(); } }) : h('span'));
    } catch (e) {
      if (mine !== seq) return;
      body.replaceChildren(errorState(e, run));
    }
  }
  let bar = null;
  if (placeholder) {
    const input = h('input', { class: 'input', type: 'search', placeholder, 'aria-label': placeholder, maxlength: 60 });
    const go = debounce(() => { if (input.value.trim() !== q) { q = input.value.trim(); page = 1; run(); } }, 350);
    input.addEventListener('input', go);
    bar = h('div', { class: 'admin-bar' }, h('div', { class: 'search' }, input), extraBar);
  } else if (extraBar) bar = h('div', { class: 'admin-bar' }, extraBar);
  run();
  return h('div', null, bar, body, pager);
}

// ---------- Страница админки ----------
export async function adminPage({ query }) {
  const blocked = guard('/admin');
  if (blocked) return blocked;
  const tab = TABS.some(([k]) => k === query.tab) ? query.tab : 'overview';

  const statsEl = h('div', { class: 'stat-grid' });
  async function refreshStats() {
    try {
      const s = await api('GET', '/admin/stats');
      const st = (n, label, attn) => h('div', { class: 'stat' + (attn ? ' attn' : '') }, h('strong', null, String(n)), h('span', null, label));
      statsEl.replaceChildren(st(s.pending, 'Заявок СМИ ждут', s.pending > 0), st(s.outlets, 'Изданий'), st(s.games, 'Игр'), st(s.news, 'Новостей'), st(s.reviews, 'Отзывов'), st(s.users, 'Пользователей'));
    } catch { /* статистика не критична */ }
  }
  refreshStats();

  const content = h('div');
  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Разделы админ-панели' }, TABS.map(([k, label]) => h('a', { href: k === 'overview' ? '/admin' : `/admin?tab=${k}`, 'aria-current': k === tab ? 'page' : null }, label)));

  const builders = {
    overview: () =>
      h(
        'div',
        { class: 'features' },
        h('div', { class: 'feature' }, h('div', { class: 'icon-box' }, icon('news', { size: 22 })), h('h3', null, 'Заявки СМИ'), h('p', null, 'Проверьте сайт издания и одобрите заявку — после этого издание сможет публиковать новости.'), h('p', null, h('a', { class: 'btn btn-sm btn-primary', href: '/admin?tab=publishers' }, 'Открыть заявки'))),
        h('div', { class: 'feature' }, h('div', { class: 'icon-box' }, icon('gamepad', { size: 22 })), h('h3', null, 'Каталог игр'), h('p', null, 'Добавляйте игры, проверяйте ссылки на магазины и выставляйте метки безопасности.'), h('p', null, h('a', { class: 'btn btn-sm btn-primary', href: '/admin/games/new' }, 'Добавить игру'))),
        h('div', { class: 'feature' }, h('div', { class: 'icon-box' }, icon('shield-check', { size: 22 })), h('h3', null, 'Модерация'), h('p', null, 'Удаляйте спам в отзывах и блокируйте нарушителей. Заблокированный пользователь сразу теряет доступ.'), h('p', null, h('a', { class: 'btn btn-sm', href: '/admin?tab=users' }, 'Пользователи')))
      ),
    publishers: () => publishersTab(refreshStats),
    games: () => gamesTab(refreshStats),
    news: () => newsTab(refreshStats),
    reviews: () => reviewsTab(refreshStats),
    users: () => usersTab(),
  };
  content.append(builders[tab]());

  return {
    title: 'Админ-панель | GameVault',
    node: h('div', { class: 'container' }, h('div', { class: 'dash-head' }, h('h1', null, 'Админ-панель')), statsEl, tabs, content),
  };
}

// ---------- Заявки СМИ ----------
function publishersTab(refreshStats) {
  let status = 'pending';
  const labels = [['pending', 'Ожидают'], ['approved', 'Одобрены'], ['rejected', 'Отклонены']];
  const listEl = h('div');
  const seg = h('nav', { class: 'tabs', 'aria-label': 'Статус заявок' });
  const paintSeg = () => seg.replaceChildren(...labels.map(([k, t]) => h('button', { type: 'button', 'aria-selected': String(k === status), onclick: () => { status = k; paintSeg(); load(); } }, t)));
  paintSeg();

  async function act(p, action) {
    try {
      if (action === 'approve') await api('POST', `/admin/publishers/${p.id}/approve`);
      else {
        const reason = await promptDialog({ title: p.status === 'approved' ? 'Отозвать допуск издания?' : 'Отклонить заявку?', text: 'Все публикации издания будут скрыты с сайта. Причину увидит представитель издания.', label: 'Причина', min: 5, confirmText: 'Отклонить', danger: true });
        if (!reason) return;
        await api('POST', `/admin/publishers/${p.id}/reject`, { reason });
      }
      toast(action === 'approve' ? 'Издание одобрено' : 'Заявка отклонена', 'success');
      refreshStats();
      load();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function load() {
    listEl.replaceChildren(spinner());
    try {
      const { items } = await api('GET', `/admin/publishers?status=${status}`);
      if (!items.length) {
        listEl.replaceChildren(emptyState({ iconName: 'news', title: 'Здесь пусто', text: status === 'pending' ? 'Новых заявок нет.' : 'В этом списке пока ничего нет.' }));
        return;
      }
      listEl.replaceChildren(
        ...items.map((p) =>
          h(
            'article',
            { class: 'list-card' },
            h('header', null, h('h3', null, p.outletName), h('span', { class: 'muted' }, fmtDateTime(p.createdAt))),
            h('p', null, p.description),
            h('p', null, h('a', { href: p.website, target: '_blank', rel: 'noopener noreferrer nofollow' }, p.website, ' ', icon('external', { size: 14 }))),
            h('p', { class: 'muted' }, `Представитель: ${p.username} · ${p.email}`),
            p.rejectReason ? h('p', { class: 'muted' }, `Причина отказа: ${p.rejectReason}`) : null,
            h('div', { class: 'list-actions' }, p.status !== 'approved' ? h('button', { class: 'btn btn-sm btn-ok', type: 'button', onclick: () => act(p, 'approve') }, icon('check', { size: 14 }), 'Одобрить') : null, p.status !== 'rejected' ? h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: () => act(p, 'reject') }, icon('x', { size: 14 }), p.status === 'approved' ? 'Отозвать допуск' : 'Отклонить') : null)
          )
        )
      );
    } catch (e) {
      listEl.replaceChildren(errorState(e, load));
    }
  }
  load();
  return h('div', null, seg, listEl);
}

// ---------- Игры ----------
function gamesTab(refreshStats) {
  return pagedPanel({
    placeholder: 'Поиск игры…',
    extraBar: h('a', { class: 'btn btn-primary push', href: '/admin/games/new' }, icon('plus', { size: 16 }), 'Добавить игру'),
    load: ({ q, page }) => api('GET', '/admin/games' + qs({ q, page, limit: 20 })),
    render: (data, reload) =>
      data.items.length
        ? table(['Название', 'Разработчик', 'Выход', 'Проверка', ''], data.items.map((g) =>
            h('tr', null,
              h('td', { class: 'wrap' }, h('a', { href: `/games/${g.slug}` }, g.title)),
              h('td', { class: 'wrap' }, g.developer),
              h('td', null, g.releaseDate ? fmtDate(g.releaseDate) : '—'),
              h('td', null, safetyBadge(g.safety)),
              h('td', { class: 'actions' },
                h('a', { class: 'btn btn-sm', href: `/admin/games/${g.id}` }, icon('edit', { size: 14 }), 'Изменить'),
                h('button', { class: 'btn btn-sm btn-danger', type: 'button', 'aria-label': `Удалить игру ${g.title}`, onclick: async () => {
                  if (!(await confirmDialog({ title: 'Удалить игру?', text: `«${g.title}» вместе с отзывами и ссылками будет удалена без возможности восстановления.`, confirmText: 'Удалить', danger: true }))) return;
                  try { await api('DELETE', `/admin/games/${g.id}`); toast('Игра удалена', 'success'); refreshStats(); reload(); } catch (e) { toast(e.message, 'error'); }
                } }, icon('trash', { size: 14 })))
            )))
        : emptyState({ iconName: 'gamepad', title: 'Игр не найдено', actions: [h('a', { class: 'btn btn-primary', href: '/admin/games/new' }, 'Добавить игру')] }),
  });
}

// ---------- Новости ----------
function newsTab(refreshStats) {
  return pagedPanel({
    extraBar: h('a', { class: 'btn btn-primary push', href: '/publisher/news/new' }, icon('plus', { size: 16 }), 'Написать новость'),
    load: ({ page }) => api('GET', '/admin/news' + qs({ page, limit: 20 })),
    render: (data, reload) =>
      data.items.length
        ? table(['Заголовок', 'Автор', 'Статус', 'Создана', ''], data.items.map((n) =>
            h('tr', null,
              h('td', { class: 'wrap' }, n.status === 'published' ? h('a', { href: `/news/${n.slug}` }, n.title) : n.title),
              h('td', { class: 'wrap' }, n.outlet || n.author || '—'),
              h('td', null, h('span', { class: 'badge ' + (n.status === 'published' ? 'badge-ok' : 'badge-muted') }, n.status === 'published' ? 'Опубликовано' : 'Черновик')),
              h('td', null, fmtDateTime(n.createdAt)),
              h('td', { class: 'actions' },
                h('a', { class: 'btn btn-sm', href: `/publisher/news/${n.id}` }, icon('edit', { size: 14 }), 'Изменить'),
                h('button', { class: 'btn btn-sm btn-danger', type: 'button', 'aria-label': `Удалить новость ${n.title}`, onclick: async () => {
                  if (!(await confirmDialog({ title: 'Удалить новость?', text: `«${n.title}» будет удалена.`, confirmText: 'Удалить', danger: true }))) return;
                  try { await api('DELETE', `/publisher/news/${n.id}`); toast('Новость удалена', 'success'); refreshStats(); reload(); } catch (e) { toast(e.message, 'error'); }
                } }, icon('trash', { size: 14 })))
            )))
        : emptyState({ iconName: 'news', title: 'Новостей пока нет' }),
  });
}

// ---------- Отзывы ----------
function reviewsTab(refreshStats) {
  return pagedPanel({
    load: ({ page }) => api('GET', '/admin/reviews' + qs({ page, limit: 20 })),
    render: (data, reload) =>
      data.items.length
        ? h('div', null, data.items.map((r) =>
            h('article', { class: 'list-card' },
              h('header', null, h('h3', null, h('a', { href: `/games/${r.gameSlug}#reviews` }, r.gameTitle)), h('span', { class: 'muted' }, `${r.author} · ${fmtDateTime(r.createdAt)} · ${r.rating}★`)),
              h('p', null, r.body),
              h('div', { class: 'list-actions' }, h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
                if (!(await confirmDialog({ title: 'Удалить отзыв?', text: `Отзыв пользователя ${r.author} будет удалён.`, confirmText: 'Удалить', danger: true }))) return;
                try { await api('DELETE', `/reviews/${r.id}`); toast('Отзыв удалён', 'success'); refreshStats(); reload(); } catch (e) { toast(e.message, 'error'); }
              } }, icon('trash', { size: 14 }), 'Удалить'))
            )))
        : emptyState({ iconName: 'star', title: 'Отзывов пока нет' }),
  });
}

// ---------- Пользователи ----------
function usersTab() {
  const ROLES = { user: 'Игрок', publisher: 'Издание', admin: 'Админ' };
  return pagedPanel({
    placeholder: 'Поиск по имени или email…',
    load: ({ q, page }) => api('GET', '/admin/users' + qs({ q, page, limit: 20 })),
    render: (data, reload) =>
      data.items.length
        ? table(['Имя', 'Email', 'Роль', 'Статус', 'Регистрация', 'Последний вход', ''], data.items.map((u) =>
            h('tr', null,
              h('td', { class: 'wrap' }, u.username),
              h('td', { class: 'wrap' }, u.email),
              h('td', null, ROLES[u.role] || u.role),
              h('td', null, h('span', { class: 'badge ' + (u.status === 'active' ? 'badge-ok' : 'badge-danger') }, u.status === 'active' ? 'Активен' : 'Заблокирован')),
              h('td', null, fmtDateTime(u.createdAt)),
              h('td', null, fmtDateTime(u.lastLoginAt)),
              h('td', { class: 'actions' }, u.role === 'admin' || u.id === state.user.id ? null : h('button', { class: 'btn btn-sm ' + (u.status === 'active' ? 'btn-danger' : 'btn-ok'), type: 'button', onclick: async () => {
                const ban = u.status === 'active';
                if (ban && !(await confirmDialog({ title: 'Заблокировать пользователя?', text: `${u.username} будет разлогинен и не сможет войти.`, confirmText: 'Заблокировать', danger: true }))) return;
                try { await api('POST', `/admin/users/${u.id}/${ban ? 'ban' : 'unban'}`); toast(ban ? 'Пользователь заблокирован' : 'Пользователь разблокирован', 'success'); reload(); } catch (e) { toast(e.message, 'error'); }
              } }, u.status === 'active' ? 'Заблокировать' : 'Разблокировать'))
            )))
        : emptyState({ iconName: 'user', title: 'Никого не найдено' }),
  });
}

// ---------- Редактор игры ----------
const SYSREQ_FIELDS = [['os', 'ОС'], ['cpu', 'Процессор'], ['ram', 'Оперативная память'], ['gpu', 'Видеокарта'], ['storage', 'Место на диске'], ['notes', 'Примечание']];

function groupError() {
  const el = h('p', { class: 'field-error', role: 'alert', hidden: true });
  return {
    el,
    input: { focus() { el.scrollIntoView({ block: 'center' }); } },
    setError(m) { el.textContent = m; el.hidden = false; },
    clearError() { el.hidden = true; },
  };
}

export async function gameEditorPage({ params }) {
  const blocked = guard('/admin/games/' + params.id);
  if (blocked) return blocked;
  const isNew = params.id === 'new';
  if (!isNew && !/^\d+$/.test(params.id)) return null;

  const [facets, g] = await Promise.all([api('GET', '/facets'), isNew ? null : api('GET', `/admin/games/${params.id}`)]);
  const val = (k, d = '') => g?.[k] ?? d;

  const fTitle = field({ name: 'title', label: 'Название', maxlength: 120, value: val('title') });
  const fDev = field({ name: 'developer', label: 'Разработчик', maxlength: 100, value: val('developer') });
  const fPub = field({ name: 'publisherName', label: 'Издатель', required: false, maxlength: 100, value: val('publisherName') });
  const fDate = field({ name: 'releaseDate', label: 'Дата выхода', type: 'date', required: false, value: val('releaseDate') });
  const fShort = field({ name: 'shortDesc', label: 'Краткое описание', textarea: true, rows: 2, maxlength: 220, counter: 220, value: val('shortDesc'), hint: 'Одна-две фразы для карточки игры (10–220 символов).' });
  const fDesc = field({ name: 'description', label: 'Описание', textarea: true, rows: 9, maxlength: 8000, counter: 8000, value: val('description'), hint: 'Минимум 30 символов. Можно использовать «## Заголовок», «- список», «**жирный**».' });
  const fCover = field({ name: 'coverUrl', label: 'Обложка (https://)', type: 'url', required: false, value: val('coverUrl'), maxlength: 600, hint: 'Оставьте пустым — будет сгенерирована заглушка. Используйте только изображения, на которые у вас есть права.' });
  const fShots = field({ name: 'screenshots', label: 'Скриншоты', textarea: true, rows: 4, required: false, value: (g?.screenshots || []).join('\n'), hint: 'По одной ссылке https:// в строке, до 12 штук.' });

  // Жанры
  const genreErr = groupError();
  const chosen = new Set(g?.genres || []);
  const genrePicker = h('div', { class: 'genre-picker', role: 'group', 'aria-label': 'Жанры' }, facets.genres.map((ge) => {
    const cb = h('input', { type: 'checkbox', value: ge.slug, checked: chosen.has(ge.slug) });
    cb.addEventListener('change', () => { cb.checked ? chosen.add(ge.slug) : chosen.delete(ge.slug); genreErr.clearError(); });
    return h('label', { class: 'pill' }, cb, h('span', null, ge.name));
  }));

  // Платформы
  const platErr = groupError();
  const plat = { windows: !!(g ? g.platforms.windows : true), mac: !!g?.platforms.mac, linux: !!g?.platforms.linux };
  const platBoxes = Object.entries({ windows: 'Windows', mac: 'macOS', linux: 'Linux' }).map(([k, label]) => {
    const cb = h('input', { type: 'checkbox', checked: plat[k] });
    cb.addEventListener('change', () => { plat[k] = cb.checked; platErr.clearError(); });
    return h('label', { class: 'pill' }, cb, h('span', null, label));
  });

  // Ссылки на магазины
  const linksErr = groupError();
  const linksBox = h('div');
  const addBtn = h('button', { class: 'btn btn-sm', type: 'button' }, icon('plus', { size: 14 }), 'Добавить ссылку');
  const linkRows = [];
  function addLinkRow(store = 'steam', url = '') {
    if (linkRows.length >= 10) return toast('Не больше 10 ссылок', 'info');
    const sel = h('select', { class: 'select', 'aria-label': 'Магазин' }, STORES.map(([k, l]) => h('option', { value: k }, l)));
    sel.value = store;
    const input = h('input', { class: 'input', type: 'url', placeholder: 'https://', maxlength: 600, 'aria-label': 'Ссылка на страницу игры' });
    input.value = url;
    const row = h('div', { class: 'link-row' }, sel, input, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': 'Удалить ссылку', onclick: () => { row.remove(); linkRows.splice(linkRows.indexOf(rec), 1); } }, icon('trash', { size: 16 })));
    const rec = { sel, input, row };
    linkRows.push(rec);
    linksBox.append(row);
  }
  addBtn.addEventListener('click', () => { addLinkRow(); linkRows.at(-1)?.input.focus(); });
  (g?.links?.length ? g.links : [{ store: 'steam', url: '' }]).forEach((l) => addLinkRow(l.store, l.url));

  // Системные требования
  const sysreq = { min: {}, rec: {} };
  const sysBlock = (key, title) =>
    h('fieldset', { class: 'group' }, h('legend', null, title), SYSREQ_FIELDS.map(([k, label]) => {
      const f = field({ name: `${key}-${k}`, label, required: false, maxlength: 160, value: g?.sysreq?.[key]?.[k] || '' });
      sysreq[key][k] = f;
      return f.root;
    }));

  // Безопасность
  const safetyId = nextId('safety');
  const safetySel = h('select', { class: 'select', id: safetyId }, h('option', { value: 'unchecked' }, 'Не проверено'), h('option', { value: 'verified' }, 'Проверено — ссылки ведут на официальные источники'), h('option', { value: 'warning' }, 'Внимание — есть вопросы к источнику'));
  safetySel.value = val('safetyStatus', 'unchecked');
  const fSafetyNote = field({ name: 'safetyNote', label: 'Комментарий к метке', required: false, maxlength: 300, value: val('safetyNote'), hint: 'Для метки «Внимание» причина обязательна — её увидят посетители.' });

  const errBox = h('div', { class: 'form-error', role: 'alert', tabindex: '-1', hidden: true });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, isNew ? 'Добавить игру' : 'Сохранить изменения');

  const form = h(
    'form',
    { novalidate: true },
    errBox,
    h('fieldset', { class: 'group' }, h('legend', null, 'Основное'), h('div', { class: 'form-grid' }, fTitle.root, fDev.root, fPub.root, fDate.root), fShort.root, fDesc.root),
    h('fieldset', { class: 'group' }, h('legend', null, 'Картинки'), fCover.root, fShots.root),
    h('fieldset', { class: 'group' }, h('legend', null, 'Жанры и платформы'), h('div', { class: 'field' }, h('span', { class: 'label' }, 'Жанры (1–5)'), genrePicker, genreErr.el), h('div', { class: 'field' }, h('span', { class: 'label' }, 'Платформы'), h('div', { class: 'pills' }, platBoxes), platErr.el)),
    h('fieldset', { class: 'group' }, h('legend', null, 'Где купить'), h('p', { class: 'field-hint' }, 'Адрес ссылки должен принадлежать выбранному магазину (например, Steam — store.steampowered.com).'), linksBox, linksErr.el, h('div', { class: 'field' }, addBtn)),
    sysBlock('min', 'Минимальные системные требования'),
    sysBlock('rec', 'Рекомендуемые системные требования'),
    h('fieldset', { class: 'group' }, h('legend', null, 'Метка проверки безопасности'), h('div', { class: 'field' }, h('label', { for: safetyId }, 'Статус'), safetySel), fSafetyNote.root),
    h('div', { class: 'form-actions' }, submit, h('a', { class: 'btn btn-ghost', href: '/admin?tab=games' }, 'Отмена'))
  );

  const all = { title: fTitle, developer: fDev, publisherName: fPub, releaseDate: fDate, shortDesc: fShort, description: fDesc, coverUrl: fCover, screenshots: fShots, genres: genreErr, platforms: platErr, links: linksErr, safetyNote: fSafetyNote };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    Object.values(all).forEach((f) => f.clearError());
    let first = null;
    const fail = (f, m) => { f.setError(m); first ||= f; };
    if (!fTitle.value.trim()) fail(fTitle, 'Укажите название.');
    if (!fDev.value.trim()) fail(fDev, 'Укажите разработчика.');
    if (fShort.value.trim().length < 10) fail(fShort, 'Краткое описание: минимум 10 символов.');
    if (fDesc.value.trim().length < 30) fail(fDesc, 'Описание: минимум 30 символов.');
    if (chosen.size < 1 || chosen.size > 5) fail(genreErr, 'Выберите от 1 до 5 жанров.');
    if (!plat.windows && !plat.mac && !plat.linux) fail(platErr, 'Отметьте хотя бы одну платформу.');
    if (safetySel.value === 'warning' && !fSafetyNote.value.trim()) fail(fSafetyNote, 'Для метки «Внимание» укажите причину.');
    if (first) return first.input.focus();

    const payload = {
      title: fTitle.value.trim(), developer: fDev.value.trim(), publisherName: fPub.value.trim(), releaseDate: fDate.value,
      shortDesc: fShort.value.trim(), description: fDesc.value.trim(), coverUrl: fCover.value.trim(),
      screenshots: fShots.value.split('\n').map((s) => s.trim()).filter(Boolean),
      genres: [...chosen], platforms: { ...plat },
      links: linkRows.map((r) => ({ store: r.sel.value, url: r.input.value.trim() })).filter((l) => l.url),
      sysreq: { min: Object.fromEntries(SYSREQ_FIELDS.map(([k]) => [k, sysreq.min[k].value.trim()])), rec: Object.fromEntries(SYSREQ_FIELDS.map(([k]) => [k, sysreq.rec[k].value.trim()])) },
      safetyStatus: safetySel.value, safetyNote: fSafetyNote.value.trim(),
    };
    setBusy(submit, true);
    try {
      if (isNew) await api('POST', '/admin/games', payload);
      else await api('PUT', `/admin/games/${g.id}`, payload);
      toast(isNew ? 'Игра добавлена' : 'Изменения сохранены', 'success');
      navigate('/admin?tab=games');
    } catch (err) {
      if (err.field === 'sysreq') { errBox.textContent = err.message; errBox.hidden = false; errBox.focus(); }
      else showApiError(err, all, errBox);
    } finally {
      setBusy(submit, false);
    }
  });

  return {
    title: `${isNew ? 'Новая игра' : 'Редактирование игры'} | GameVault`,
    node: h('div', { class: 'container' }, breadcrumbs([{ label: 'Админ-панель', href: '/admin' }, { label: 'Игры', href: '/admin?tab=games' }, { label: isNew ? 'Новая игра' : g.title }]), h('div', { class: 'dash-head' }, h('h1', null, isNew ? 'Новая игра' : 'Редактирование игры')), h('div', { class: 'panel' }, form)),
  };
}
