import { h, icon, plural, debounce } from '../dom.js';
import { api, qs } from '../api.js';
import { updateUrl } from '../router.js';
import { gameCard, skeletonGrid, emptyState, errorState, pagination, nextId } from '../ui.js';
import { createSearch } from '../search.js';

const SORTS = [
  ['new', 'Новые релизы'],
  ['rating', 'По рейтингу'],
  ['reviews', 'По числу отзывов'],
  ['title', 'По названию (А–Я)'],
  ['added', 'Недавно добавленные'],
];
const PLATFORMS = [['', 'Любая'], ['windows', 'Windows'], ['mac', 'macOS'], ['linux', 'Linux']];
const PAGE_SIZE = 12;

export async function catalogPage({ query }) {
  const facets = await api('GET', '/facets');
  const genreName = new Map(facets.genres.map((g) => [g.slug, g.name]));
  const storeName = new Map(facets.stores.map((s) => [s.key, s.label]));

  // Состояние целиком берётся из адреса, поэтому страницу можно сохранить в закладки и отправить другу.
  const st = {
    q: (query.q || '').slice(0, 100),
    genre: new Set((query.genre || '').split(',').filter((g) => genreName.has(g))),
    platform: PLATFORMS.some(([k]) => k && k === query.platform) ? query.platform : '',
    store: storeName.has(query.store) ? query.store : '',
    safe: query.safe === '1',
    rating: [3, 4, 5].includes(+query.rating) ? +query.rating : 0,
    year: facets.years.includes(+query.year) ? String(+query.year) : '',
    sort: SORTS.some(([k]) => k === query.sort) ? query.sort : 'new',
    page: Math.max(1, parseInt(query.page, 10) || 1),
  };

  const params = () => ({
    q: st.q.trim(),
    genre: [...st.genre].join(','),
    platform: st.platform,
    store: st.store,
    safe: st.safe ? '1' : '',
    rating: st.rating || '',
    year: st.year,
    sort: st.sort === 'new' ? '' : st.sort,
    page: st.page > 1 ? st.page : '',
  });

  // ----- Элементы управления -----
  const searchCtl = createSearch({ placeholder: 'Название, разработчик…', value: st.q, suggestions: false, onSubmit: (q) => { st.q = q; st.page = 1; apply(); } });
  searchCtl.input.setAttribute('aria-label', 'Поиск по каталогу');
  const onType = debounce(() => {
    if (searchCtl.input.value.trim() === st.q.trim()) return;
    st.q = searchCtl.input.value;
    st.page = 1;
    apply();
  }, 350);
  searchCtl.input.addEventListener('input', onType);

  const genreBoxes = new Map();
  const genreList = h(
    'div',
    { class: 'genre-list' },
    facets.genres.map((g) => {
      const cb = h('input', { type: 'checkbox', value: g.slug, checked: st.genre.has(g.slug) });
      cb.addEventListener('change', () => {
        cb.checked ? st.genre.add(g.slug) : st.genre.delete(g.slug);
        st.page = 1;
        apply();
      });
      genreBoxes.set(g.slug, cb);
      return h('label', { class: 'check' }, cb, h('span', null, g.name), h('span', { class: 'count' }, String(g.count)));
    })
  );

  const platformName = nextId('platform');
  const platformRadios = new Map();
  const platformPills = h(
    'div',
    { class: 'pills' },
    PLATFORMS.map(([k, label]) => {
      const r = h('input', { type: 'radio', name: platformName, value: k, checked: st.platform === k });
      r.addEventListener('change', () => { st.platform = k; st.page = 1; apply(); });
      platformRadios.set(k, r);
      return h('label', { class: 'pill' }, r, h('span', null, label));
    })
  );

  const selectField = (label, options, get, set) => {
    const id = nextId('sel');
    const sel = h('select', { class: 'select', id }, options.map(([v, t]) => h('option', { value: v }, t)));
    sel.value = String(get());
    sel.addEventListener('change', () => { set(sel.value); st.page = 1; apply(); });
    return { root: h('div', { class: 'field' }, h('label', { for: id }, label), sel), sel };
  };
  const storeSel = selectField('Магазин', [['', 'Любой'], ...facets.stores.map((s) => [s.key, `${s.label} (${s.count})`])], () => st.store, (v) => (st.store = v));
  const yearSel = selectField('Год выхода', [['', 'Любой'], ...facets.years.map((y) => [String(y), String(y)])], () => st.year, (v) => (st.year = v));
  const ratingSel = selectField('Рейтинг', [['0', 'Любой'], ['3', 'от 3 и выше'], ['4', 'от 4 и выше'], ['5', 'только 5']], () => st.rating, (v) => (st.rating = +v));

  const safeCb = h('input', { type: 'checkbox', checked: st.safe });
  safeCb.addEventListener('change', () => { st.safe = safeCb.checked; st.page = 1; apply(); });

  const resetBtn = h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => resetAll() }, 'Сбросить фильтры');

  const filters = h(
    'aside',
    { class: 'filters', id: 'filters', 'aria-label': 'Фильтры' },
    h('fieldset', null, h('legend', null, 'Жанры'), genreList),
    h('fieldset', null, h('legend', null, 'Платформа'), platformPills),
    storeSel.root,
    yearSel.root,
    ratingSel.root,
    h('label', { class: 'check', }, safeCb, h('span', null, 'Только с меткой «Проверено»')),
    h('div', { class: 'field' }),
    resetBtn
  );

  const sortId = nextId('sort');
  const sortSel = h('select', { class: 'select', id: sortId, 'aria-label': 'Сортировка' }, SORTS.map(([k, t]) => h('option', { value: k }, t)));
  sortSel.value = st.sort;
  sortSel.addEventListener('change', () => { st.sort = sortSel.value; st.page = 1; apply(); });

  const countEl = h('div', { class: 'count', role: 'status', 'aria-live': 'polite' }, 'Загрузка…');
  const toggleBtn = h('button', { class: 'btn filter-toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'filters' }, icon('filter', { size: 18 }), 'Фильтры');
  const layout = h('div', { class: 'catalog' });
  toggleBtn.addEventListener('click', () => {
    const open = layout.classList.toggle('show-filters');
    toggleBtn.setAttribute('aria-expanded', String(open));
  });
  const activeBox = h('div', { class: 'active-filters' });
  const results = h('div', { 'aria-live': 'off' });
  const pager = h('div');
  const toolbar = h('div', { class: 'toolbar' }, countEl, toggleBtn, sortSel);

  // ----- Логика -----
  function activeChips() {
    const chips = [];
    const add = (label, remove) =>
      chips.push(h('button', { class: 'tag-x', type: 'button', onclick: () => { remove(); st.page = 1; apply(); }, 'aria-label': `Убрать фильтр: ${label}` }, label, icon('x', { size: 14 })));
    if (st.q.trim()) add(`«${st.q.trim()}»`, () => { st.q = ''; });
    for (const g of st.genre) add(genreName.get(g), () => st.genre.delete(g));
    if (st.platform) add(PLATFORMS.find(([k]) => k === st.platform)[1], () => { st.platform = ''; });
    if (st.store) add(storeName.get(st.store), () => { st.store = ''; });
    if (st.year) add(`${st.year} год`, () => { st.year = ''; });
    if (st.rating) add(`Рейтинг от ${st.rating}`, () => { st.rating = 0; });
    if (st.safe) add('Проверено', () => { st.safe = false; });
    return chips;
  }

  function syncControls() {
    searchCtl.input.value = st.q;
    for (const [slug, cb] of genreBoxes) cb.checked = st.genre.has(slug);
    for (const [k, r] of platformRadios) r.checked = st.platform === k;
    storeSel.sel.value = st.store;
    yearSel.sel.value = st.year;
    ratingSel.sel.value = String(st.rating);
    safeCb.checked = st.safe;
    sortSel.value = st.sort;
    activeBox.replaceChildren(...activeChips());
  }

  function resetAll() {
    Object.assign(st, { q: '', genre: new Set(), platform: '', store: '', safe: false, rating: 0, year: '', sort: 'new', page: 1 });
    apply();
  }

  let seq = 0;
  async function load({ scroll = false } = {}) {
    const mine = ++seq;
    syncControls();
    results.replaceChildren(skeletonGrid(PAGE_SIZE));
    pager.replaceChildren();
    let data;
    try {
      data = await api('GET', '/games' + qs({ ...params(), limit: PAGE_SIZE }));
    } catch (e) {
      if (mine !== seq) return;
      countEl.textContent = 'Ошибка загрузки';
      results.replaceChildren(errorState(e, () => load()));
      return;
    }
    if (mine !== seq) return; // пришёл ответ на уже устаревший запрос
    if (!data.items.length && data.total > 0 && st.page > data.pages) {
      st.page = data.pages;
      updateUrl('/games' + qs(params()));
      return load();
    }
    countEl.textContent = data.total ? `Найдено: ${data.total} ${plural(data.total, ['игра', 'игры', 'игр'])}` : 'Ничего не найдено';
    if (!data.items.length) {
      const filtered = activeChips().length > 0;
      results.replaceChildren(
        emptyState({
          title: filtered ? 'По вашему запросу игр нет' : 'Каталог пока пуст',
          text: filtered ? 'Попробуйте изменить слова поиска или убрать часть фильтров.' : 'Игры появятся здесь, как только администратор их добавит.',
          actions: filtered ? [h('button', { class: 'btn btn-primary', type: 'button', onclick: resetAll }, 'Сбросить фильтры')] : [],
        })
      );
    } else {
      results.replaceChildren(h('div', { class: 'grid' }, data.items.map(gameCard)));
    }
    pager.replaceChildren(pagination({ page: data.page, pages: data.pages, onPage: (p) => { st.page = p; apply({ push: true, scroll: true }); } }));
    if (scroll) toolbar.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function apply({ push = false, scroll = false } = {}) {
    updateUrl('/games' + qs(params()), { replace: !push });
    load({ scroll });
  }

  layout.append(filters, h('section', { 'aria-label': 'Результаты' }, toolbar, activeBox, results, pager));
  load();

  return {
    title: 'Каталог игр для ПК | GameVault',
    node: h('div', { class: 'container' }, h('div', { class: 'page-head' }, h('h1', null, 'Каталог игр'), h('p', null, 'Ищите по названию и фильтруйте по жанрам, платформам, магазинам и оценкам игроков.')), h('div', { class: 'news-toolbar' }, searchCtl.form), layout),
  };
}
