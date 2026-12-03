import { h } from './dom.js';
import { emptyState, errorState } from './ui.js';

const routes = [];
let token = 0;
let mainEl;
let afterRender = () => {};

/** route('/games/:slug', async ({params, query}) => ({ title, node }) | { redirect } | null) */
export function route(pattern, handler) {
  const keys = [];
  const src = pattern.replace(/\/:([a-zA-Z]+)/g, (_, k) => {
    keys.push(k);
    return '/([^/]+)';
  });
  routes.push({ re: new RegExp('^' + src + '/?$'), keys, handler });
}

export function navigate(url, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  return render({ focus: true });
}

/** Обновляет адрес без перерисовки страницы (для фильтров каталога). */
export function updateUrl(url, { replace = true } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
}

const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function notFound() {
  return {
    title: 'Страница не найдена | GameVault',
    node: h(
      'div',
      { class: 'container', },
      h('div', { class: 'page-head' }),
      emptyState({
        iconName: 'search',
        title: 'Страница не найдена',
        text: 'Возможно, ссылка устарела или в адресе опечатка.',
        actions: [h('a', { class: 'btn btn-primary', href: '/' }, 'На главную'), h('a', { class: 'btn', href: '/games' }, 'Открыть каталог')],
      })
    ),
  };
}

export async function render({ focus = false } = {}) {
  const my = ++token;
  const url = new URL(location.href);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/';
  const query = Object.fromEntries(url.searchParams);
  let result = null;
  let matched = false;
  mainEl.setAttribute('aria-busy', 'true');
  try {
    for (const r of routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      matched = true;
      const params = {};
      r.keys.forEach((k, i) => (params[k] = safeDecode(m[i + 1])));
      result = await r.handler({ params, query, path });
      break;
    }
    if (!matched) result = notFound();
  } catch (e) {
    if (e?.status === 404) result = notFound();
    else {
      console.error(e);
      result = { title: 'Ошибка | GameVault', node: h('div', { class: 'container' }, h('div', { class: 'page-head' }), errorState(e, () => render())) };
    }
  }
  if (my !== token) return; // за это время пользователь перешёл на другую страницу
  if (result?.redirect) {
    history.replaceState(null, '', result.redirect);
    return render({ focus });
  }
  if (!result) result = notFound();
  mainEl.replaceChildren(result.node);
  mainEl.removeAttribute('aria-busy');
  document.title = result.title;
  window.scrollTo(0, 0);
  if (focus) mainEl.focus({ preventScroll: true });
  afterRender(path);
}

function isInternalNavigable(a) {
  if (a.target && a.target !== '_self') return false;
  if (a.hasAttribute('download')) return false;
  if (a.origin !== location.origin) return false;
  if (/^\/(api|art)\//.test(a.pathname)) return false;
  if (/\.[a-z0-9]{2,5}$/i.test(a.pathname)) return false; // sitemap.xml, robots.txt и т.п.
  return true;
}

export function startRouter({ main, onRender }) {
  mainEl = main;
  if (onRender) afterRender = onRender;
  history.scrollRestoration = 'manual';
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.('a[href]');
    if (!a || !isInternalNavigable(a)) return;
    e.preventDefault();
    const next = a.pathname + a.search + a.hash;
    if (next === location.pathname + location.search + location.hash) {
      window.scrollTo(0, 0);
      return;
    }
    navigate(next);
  });
  window.addEventListener('popstate', () => render());
  return render();
}
