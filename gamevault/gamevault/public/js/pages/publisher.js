import { h, icon, fmtDateTime } from '../dom.js';
import { api } from '../api.js';
import { state, setUser, canPublish } from '../state.js';
import { navigate } from '../router.js';
import { field, setBusy, showApiError, toast, confirmDialog, emptyState, breadcrumbs, nextId } from '../ui.js';
import { renderProse } from '../prose.js';

const STATUS_BADGE = {
  published: ['badge-ok', 'Опубликовано'],
  draft: ['badge-muted', 'Черновик'],
};

async function freshUser() {
  try {
    const me = await api('GET', '/auth/me');
    if (JSON.stringify(me.user) !== JSON.stringify(state.user)) setUser(me.user);
  } catch { /* оставляем то, что есть */ }
}

function gate(path) {
  if (!state.user) return { redirect: '/login?next=' + encodeURIComponent(path) };
  if (state.user.role !== 'publisher' && state.user.role !== 'admin') {
    return {
      title: 'Раздел для изданий | GameVault',
      node: h('div', { class: 'container' }, h('div', { class: 'page-head' }, h('h1', null, 'Раздел для изданий')), emptyState({ iconName: 'news', title: 'Этот раздел доступен аккаунтам изданий', text: 'Публиковать новости могут только зарегистрированные СМИ. Чтобы подать заявку, выйдите из аккаунта игрока и зарегистрируйте издание отдельным аккаунтом.', actions: [h('a', { class: 'btn', href: '/account' }, 'Мой аккаунт')] })),
    };
  }
  return null;
}

// ---------- Кабинет издания ----------
export async function publisherDashboardPage() {
  if (state.user) await freshUser();
  const blocked = gate('/publisher');
  if (blocked) return blocked;
  const u = state.user;
  const pub = u.publisher;
  const isAdmin = u.role === 'admin';

  const head = (title, actions = []) => h('div', { class: 'dash-head' }, h('h1', null, title), h('div', { class: 'list-actions' }, actions));

  if (!isAdmin && pub.status !== 'approved') {
    const rejected = pub.status === 'rejected';
    return {
      title: 'Кабинет издания | GameVault',
      node: h(
        'div',
        { class: 'container' },
        head(pub.outletName),
        h(
          'div',
          { class: 'notice ' + (rejected ? 'notice-danger' : 'notice-warn') },
          icon(rejected ? 'alert' : 'clock', { size: 22 }),
          h('p', null, rejected ? [h('strong', null, 'Заявка отклонена. '), pub.rejectReason ? `Причина: ${pub.rejectReason}` : 'Свяжитесь с администрацией сайта.'] : [h('strong', null, 'Заявка на рассмотрении. '), 'Модератор проверит данные издания, после чего вы сможете публиковать новости. Эта страница обновится автоматически при следующем заходе.'])
        ),
        h('div', { class: 'panel' }, h('h2', null, 'Пока вы ждёте'), h('p', { class: 'muted' }, 'Вы можете пользоваться сайтом как обычный игрок: читать новости, оценивать игры и оставлять отзывы.'), h('a', { class: 'btn btn-primary', href: '/games' }, 'Открыть каталог'))
      ),
    };
  }

  const { items } = await api('GET', '/publisher/news');
  const tbody = h('tbody');
  const wrap = h('div');

  function renderTable(list) {
    if (!list.length) {
      wrap.replaceChildren(emptyState({ iconName: 'news', title: 'Публикаций пока нет', text: 'Напишите первую новость — она появится на сайте сразу после публикации.', actions: [h('a', { class: 'btn btn-primary', href: '/publisher/news/new' }, icon('plus', { size: 16 }), 'Написать новость')] }));
      return;
    }
    tbody.replaceChildren(
      ...list.map((n) => {
        const [cls, label] = STATUS_BADGE[n.status] || STATUS_BADGE.draft;
        return h(
          'tr',
          null,
          h('td', { class: 'wrap' }, n.status === 'published' ? h('a', { href: `/news/${n.slug}` }, n.title) : n.title),
          h('td', null, h('span', { class: 'badge ' + cls }, label)),
          h('td', null, fmtDateTime(n.publishedAt || n.createdAt)),
          h(
            'td',
            { class: 'actions' },
            h('a', { class: 'btn btn-sm', href: `/publisher/news/${n.id}` }, icon('edit', { size: 14 }), 'Изменить'),
            h('button', {
              class: 'btn btn-sm btn-danger',
              type: 'button',
              'aria-label': `Удалить: ${n.title}`,
              onclick: async () => {
                if (!(await confirmDialog({ title: 'Удалить новость?', text: `«${n.title}» будет удалена без возможности восстановления.`, confirmText: 'Удалить', danger: true }))) return;
                try {
                  await api('DELETE', `/publisher/news/${n.id}`);
                  toast('Новость удалена', 'success');
                  list = list.filter((x) => x.id !== n.id);
                  renderTable(list);
                } catch (e) {
                  toast(e.message, 'error');
                }
              },
            }, icon('trash', { size: 14 }))
          )
        );
      })
    );
    wrap.replaceChildren(h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Заголовок'), h('th', null, 'Статус'), h('th', null, 'Дата'), h('th', null, ''))), tbody)));
  }
  renderTable(items);

  return {
    title: 'Кабинет издания | GameVault',
    node: h(
      'div',
      { class: 'container' },
      head(isAdmin ? 'Мои публикации' : pub.outletName, [h('a', { class: 'btn btn-primary', href: '/publisher/news/new' }, icon('plus', { size: 16 }), 'Написать новость')]),
      !isAdmin ? h('div', { class: 'notice notice-ok' }, icon('shield-check', { size: 22 }), h('p', null, 'Издание подтверждено. Ваши материалы публикуются от имени «', h('strong', null, pub.outletName), '».')) : null,
      wrap
    ),
  };
}

// ---------- Редактор новости ----------
export async function newsEditorPage({ params }) {
  if (state.user) await freshUser();
  const blocked = gate('/publisher/news/' + params.id);
  if (blocked) return blocked;
  if (!canPublish()) return { redirect: '/publisher' };

  const isNew = params.id === 'new';
  if (!isNew && !/^\d+$/.test(params.id)) return null;
  const [existing, games] = await Promise.all([isNew ? null : api('GET', `/publisher/news/${params.id}`), api('GET', '/games-lookup')]);

  const fTitle = field({ name: 'title', label: 'Заголовок', maxlength: 140, counter: 140, value: existing?.title || '' });
  const fSummary = field({ name: 'summary', label: 'Краткое описание', textarea: true, rows: 3, maxlength: 280, counter: 280, value: existing?.summary || '', hint: 'Показывается в карточках и в результатах поиска (20–280 символов).' });
  const fBody = field({ name: 'body', label: 'Текст новости', textarea: true, rows: 14, maxlength: 20000, counter: 20000, value: existing?.body || '', hint: 'Минимум 100 символов. Разметка: «## Заголовок», «- пункт списка», «**жирный**», «*курсив*», «[текст](https://ссылка)».' });
  const fCover = field({ name: 'coverUrl', label: 'Обложка (ссылка на картинку)', type: 'url', required: false, placeholder: 'https://', value: existing?.coverUrl || '', maxlength: 600, hint: 'Только https://. Используйте изображения, на которые у вас есть права.' });
  const fSource = field({ name: 'sourceUrl', label: 'Ссылка на первоисточник', type: 'url', required: false, placeholder: 'https://', value: existing?.sourceUrl || '', maxlength: 600, hint: 'Если новость основана на сообщении разработчика или другого издания — укажите источник.' });

  const gameId = nextId('game');
  const gameSel = h('select', { class: 'select', id: gameId }, h('option', { value: '' }, 'Без привязки к игре'), games.items.map((g) => h('option', { value: g.slug }, g.title)));
  gameSel.value = existing?.gameSlug || '';
  const gameField = h('div', { class: 'field' }, h('label', { for: gameId }, 'Игра из каталога', h('span', { class: 'optional' }, ' (необязательно)')), gameSel, h('p', { class: 'field-hint' }, 'Новость появится на странице выбранной игры.'));

  const errBox = h('div', { class: 'form-error', role: 'alert', tabindex: '-1', hidden: true });
  const previewBox = h('div', { class: 'panel', hidden: true });
  const editorBox = h('div');
  let previewing = false;
  const tabEdit = h('button', { type: 'button', 'aria-selected': 'true' }, 'Редактор');
  const tabPrev = h('button', { type: 'button', 'aria-selected': 'false' }, 'Предпросмотр');
  const setMode = (prev) => {
    previewing = prev;
    tabEdit.setAttribute('aria-selected', String(!prev));
    tabPrev.setAttribute('aria-selected', String(prev));
    editorBox.hidden = prev;
    previewBox.hidden = !prev;
    if (prev) {
      previewBox.replaceChildren(h('h1', null, fTitle.value || 'Без заголовка'), h('p', { class: 'lead' }, fSummary.value), renderProse(fBody.value));
    }
  };
  tabEdit.addEventListener('click', () => setMode(false));
  tabPrev.addEventListener('click', () => setMode(true));

  const wasPublished = existing?.status === 'published';
  const btnDraft = h('button', { class: 'btn', type: 'submit', value: 'draft' }, wasPublished ? 'Снять с публикации' : 'Сохранить черновик');
  const btnPublish = h('button', { class: 'btn btn-primary', type: 'submit', value: 'published' }, wasPublished ? 'Сохранить изменения' : 'Опубликовать');
  editorBox.append(fTitle.root, fSummary.root, fBody.root, h('div', { class: 'form-grid' }, fCover.root, fSource.root), gameField);

  const form = h(
    'form',
    { novalidate: true },
    errBox,
    h('nav', { class: 'tabs', 'aria-label': 'Режим' }, tabEdit, tabPrev),
    editorBox,
    previewBox,
    h(
      'div',
      { class: 'form-actions' },
      btnPublish,
      btnDraft,
      h('a', { class: 'btn btn-ghost', href: '/publisher' }, 'Отмена'),
      !isNew ? h('button', { class: 'btn btn-danger', type: 'button', onclick: remove }, icon('trash', { size: 16 }), 'Удалить') : null
    )
  );

  async function remove() {
    if (!(await confirmDialog({ title: 'Удалить новость?', text: 'Это действие нельзя отменить.', confirmText: 'Удалить', danger: true }))) return;
    try {
      await api('DELETE', `/publisher/news/${existing.id}`);
      toast('Новость удалена', 'success');
      navigate('/publisher');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  const all = { title: fTitle, summary: fSummary, body: fBody, coverUrl: fCover, sourceUrl: fSource };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (previewing) setMode(false);
    errBox.hidden = true;
    Object.values(all).forEach((f) => f.clearError());
    const status = e.submitter?.value === 'draft' ? 'draft' : 'published';
    let first = null;
    const fail = (f, m) => { f.setError(m); first ||= f; };
    if (fTitle.value.trim().length < 5) fail(fTitle, 'Заголовок: минимум 5 символов.');
    const sl = fSummary.value.trim().length;
    if (sl < 20 || sl > 280) fail(fSummary, 'Краткое описание: от 20 до 280 символов.');
    const bl = fBody.value.trim().length;
    if (bl < 100) fail(fBody, `Текст новости: минимум 100 символов (сейчас ${bl}).`);
    for (const f of [fCover, fSource]) {
      const v = f.value.trim();
      if (v && !/^https:\/\/\S+$/i.test(v)) fail(f, 'Нужна ссылка, начинающаяся с https://');
    }
    if (first) return first.input.focus();

    const btn = status === 'draft' ? btnDraft : btnPublish;
    setBusy(btn, true);
    btnDraft.disabled = btnPublish.disabled = true;
    try {
      const body = { title: fTitle.value.trim(), summary: fSummary.value.trim(), body: fBody.value.trim(), coverUrl: fCover.value.trim(), sourceUrl: fSource.value.trim(), gameSlug: gameSel.value, status };
      if (isNew) await api('POST', '/publisher/news', body);
      else await api('PUT', `/publisher/news/${existing.id}`, body);
      toast(status === 'published' ? 'Новость опубликована' : 'Черновик сохранён', 'success');
      navigate('/publisher');
    } catch (err) {
      showApiError(err, { ...all, gameSlug: { setError: (m) => { errBox.textContent = m; errBox.hidden = false; }, input: errBox } }, errBox);
      btnDraft.disabled = btnPublish.disabled = false;
    } finally {
      setBusy(btn, false);
      btnDraft.disabled = btnPublish.disabled = false;
    }
  });

  return {
    title: `${isNew ? 'Новая новость' : 'Редактирование'} | GameVault`,
    node: h('div', { class: 'container' }, breadcrumbs([{ label: 'Кабинет', href: '/publisher' }, { label: isNew ? 'Новая новость' : 'Редактирование' }]), h('div', { class: 'dash-head' }, h('h1', null, isNew ? 'Новая новость' : 'Редактирование новости')), h('div', { class: 'panel' }, form)),
  };
}

