import { h, icon, plural, fmtDate } from '../dom.js';
import { api, qs } from '../api.js';
import { updateUrl } from '../router.js';
import { createSearch } from '../search.js';
import { img, newsCard, skeletonGrid, emptyState, errorState, pagination, breadcrumbs } from '../ui.js';
import { renderProse } from '../prose.js';

const PAGE_SIZE = 9;

export async function newsListPage({ query }) {
  const st = {
    q: (query.q || '').slice(0, 100),
    game: query.game || '',
    outlet: query.outlet || '',
    page: Math.max(1, parseInt(query.page, 10) || 1),
  };
  const params = () => ({ q: st.q.trim(), game: st.game, outlet: st.outlet, page: st.page > 1 ? st.page : '' });
  const countEl = h('div', { class: 'muted', role: 'status', 'aria-live': 'polite' });
  const results = h('div');
  const pager = h('div');
  const filterBox = h('div');

  const search = createSearch({ placeholder: 'Поиск по новостям…', value: st.q, suggestions: false, onSubmit: (q) => { st.q = q; st.page = 1; apply(); } });
  search.input.setAttribute('aria-label', 'Поиск по новостям');

  let seq = 0;
  async function load({ scroll = false } = {}) {
    const mine = ++seq;
    search.input.value = st.q;
    filterBox.replaceChildren(
      st.game || st.outlet
        ? h('button', { class: 'tag-x', type: 'button', onclick: () => { st.game = ''; st.outlet = ''; st.page = 1; apply(); } }, st.game ? 'Новости выбранной игры' : 'Новости выбранного издания', icon('x', { size: 14 }))
        : null
    );
    results.replaceChildren(skeletonGrid(PAGE_SIZE, 'grid-news'));
    pager.replaceChildren();
    let data;
    try {
      data = await api('GET', '/news' + qs({ ...params(), limit: PAGE_SIZE }));
    } catch (e) {
      if (mine !== seq) return;
      countEl.textContent = '';
      results.replaceChildren(errorState(e, () => load()));
      return;
    }
    if (mine !== seq) return;
    if (!data.items.length && data.total > 0 && st.page > data.pages) {
      st.page = data.pages;
      updateUrl('/news' + qs(params()));
      return load();
    }
    countEl.textContent = data.total ? `${data.total} ${plural(data.total, ['новость', 'новости', 'новостей'])}` : '';
    results.replaceChildren(
      data.items.length
        ? h('div', { class: 'grid grid-news' }, data.items.map(newsCard))
        : emptyState({ iconName: 'news', title: st.q || st.game || st.outlet ? 'Новостей не найдено' : 'Новостей пока нет', text: st.q ? 'Попробуйте изменить запрос.' : 'Публикации появятся здесь, как только издания начнут их добавлять.', actions: st.q || st.game || st.outlet ? [h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { st.q = ''; st.game = ''; st.outlet = ''; st.page = 1; apply(); } }, 'Показать все новости')] : [] })
    );
    pager.replaceChildren(pagination({ page: data.page, pages: data.pages, onPage: (p) => { st.page = p; apply({ push: true, scroll: true }); } }));
    if (scroll) results.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function apply({ push = false, scroll = false } = {}) {
    updateUrl('/news' + qs(params()), { replace: !push });
    load({ scroll });
  }
  load();

  return {
    title: 'Игровые новости | GameVault',
    node: h('div', { class: 'container' }, h('div', { class: 'page-head' }, h('h1', null, 'Игровые новости'), h('p', null, 'Материалы от проверенных изданий и редакции GameVault.')), h('div', { class: 'news-toolbar' }, search.form, countEl, filterBox), results, pager),
  };
}

export async function newsArticlePage({ params }) {
  const n = await api('GET', `/news/${encodeURIComponent(params.slug)}`);
  const updated = n.updatedAt && new Date(n.updatedAt) - new Date(n.publishedAt) > 60_000;

  const outletName = n.outlet.slug ? h('a', { href: `/news?outlet=${encodeURIComponent(n.outlet.slug)}` }, n.outlet.name) : h('span', null, n.outlet.name);
  const article = h(
    'article',
    { class: 'article' },
    breadcrumbs([{ label: 'Главная', href: '/' }, { label: 'Новости', href: '/news' }, { label: n.title }]),
    h('h1', null, n.title),
    h('div', { class: 'article-meta' }, h('span', null, 'Автор: ', outletName), h('time', { datetime: n.publishedAt }, fmtDate(n.publishedAt)), updated ? h('span', null, `Обновлено: ${fmtDate(n.updatedAt)}`) : null, n.game ? h('a', { class: 'chip', href: `/games/${n.game.slug}` }, icon('gamepad', { size: 12 }), n.game.title) : null),
    n.coverUrl ? h('div', { class: 'article-cover' }, img(n.coverUrl, '', { loading: 'eager' })) : null,
    h('p', { class: 'lead' }, n.summary),
    renderProse(n.body),
    n.sourceUrl ? h('div', { class: 'source-box' }, h('strong', null, 'Источник: '), h('a', { href: n.sourceUrl, target: '_blank', rel: 'noopener noreferrer nofollow' }, n.sourceUrl)) : null,
    n.outlet.slug && n.outlet.about
      ? h('div', { class: 'outlet-box' }, h('h3', null, n.outlet.name), h('p', null, n.outlet.about), n.outlet.website ? h('a', { href: n.outlet.website, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'Сайт издания ', icon('external', { size: 14 })) : null)
      : null
  );

  return {
    title: `${n.title} | GameVault`,
    node: h('div', { class: 'container' }, article, n.more.length ? h('section', { class: 'section' }, h('h2', null, 'Читайте также'), h('div', { class: 'grid grid-news' }, n.more.map(newsCard))) : null),
  };
}
