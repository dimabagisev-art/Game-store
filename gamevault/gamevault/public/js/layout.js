import { h, icon, avatar } from './dom.js';
import { api } from './api.js';
import { state, setUser, isAdmin, onUserChange } from './state.js';
import { createSearch } from './search.js';
import { navigate } from './router.js';
import { toast } from './ui.js';

const NAV = [
  ['/', 'Главная'],
  ['/games', 'Каталог'],
  ['/news', 'Новости'],
];

let headerEl;
let currentPath = '/';

function logoMark() {
  // Тот же знак, что и в favicon.svg
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('class', 'logo-mark');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML =
    '<defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs>' +
    '<rect width="64" height="64" rx="16" fill="url(#lg)"/>' +
    '<path d="M32 14 46 20v11c0 9-6 15-14 19-8-4-14-10-14-19V20z" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>' +
    '<path d="M25 31h14M32 24v14" stroke="#fff" stroke-width="4" stroke-linecap="round"/>';
  return svg;
}

function themeButton() {
  const isLight = () => document.documentElement.getAttribute('data-theme') === 'light';
  const btn = h('button', { class: 'icon-btn', type: 'button' });
  const paint = () => {
    btn.replaceChildren(icon(isLight() ? 'moon' : 'sun', { size: 20 }));
    btn.setAttribute('aria-label', isLight() ? 'Включить тёмную тему' : 'Включить светлую тему');
  };
  btn.addEventListener('click', () => {
    const next = isLight() ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('gv-theme', next); } catch { /* приватный режим */ }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'light' ? '#f3f4fa' : '#0a0c13');
    paint();
  });
  paint();
  return btn;
}

function userMenu(user) {
  const menu = h('div', { class: 'menu', id: 'user-menu', hidden: true });
  const trigger = h('button', { class: 'user-btn', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'user-menu' }, avatar(user.username), h('span', { class: 'user-name' }, user.username));
  const wrap = h('div', { class: 'user-menu' }, trigger, menu);
  const close = () => {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  };
  const link = (href, ic, text) => h('a', { href, onclick: close }, icon(ic, { size: 18 }), text);

  menu.append(h('div', { class: 'menu-head' }, user.email), link('/account', 'user', 'Мой аккаунт'));
  if (user.role === 'publisher') menu.append(link('/publisher', 'news', 'Кабинет издания'));
  if (isAdmin()) {
    menu.append(link('/publisher', 'news', 'Мои публикации'), link('/admin', 'dashboard', 'Админ-панель'));
  }
  menu.append(
    h('div', { class: 'menu-sep' }),
    h('button', {
      type: 'button',
      onclick: async () => {
        close();
        try {
          await api('POST', '/auth/logout');
        } catch { /* выходим локально в любом случае */ }
        setUser(null);
        toast('Вы вышли из аккаунта', 'info');
        navigate('/');
      },
    }, icon('logout', { size: 18 }), 'Выйти')
  );

  trigger.addEventListener('click', () => {
    const willOpen = menu.hidden;
    menu.hidden = !willOpen;
    trigger.setAttribute('aria-expanded', String(willOpen));
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      close();
      trigger.focus();
    }
  });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
  wrap.addEventListener('focusout', (e) => { if (e.relatedTarget && !wrap.contains(e.relatedTarget)) close(); });
  return wrap;
}

export function renderHeader() {
  const user = state.user;
  const search = createSearch();
  const navLinks = NAV.map(([href, label]) => h('a', { href, dataset: { nav: href }, 'aria-current': isActive(href) ? 'page' : null }, label));
  const toggle = h('button', { class: 'icon-btn menu-toggle', type: 'button', 'aria-label': 'Открыть меню', 'aria-expanded': 'false', 'aria-controls': 'header-panel' }, icon('menu', { size: 20 }));
  toggle.addEventListener('click', () => {
    const open = headerEl.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
    toggle.replaceChildren(icon(open ? 'x' : 'menu', { size: 20 }));
  });

  const authArea = user
    ? userMenu(user)
    : h('div', { class: 'auth-links' }, h('a', { class: 'btn btn-ghost btn-sm', href: '/login' }, 'Войти'), ' ', h('a', { class: 'btn btn-primary btn-sm', href: '/register' }, 'Регистрация'));

  headerEl.replaceChildren(
    h(
      'div',
      { class: 'container header-inner' },
      h('a', { class: 'logo', href: '/', 'aria-label': 'GameVault — на главную' }, logoMark(), h('span', null, 'Game', h('em', null, 'Vault'))),
      h('div', { class: 'header-panel', id: 'header-panel' }, h('nav', { class: 'nav', 'aria-label': 'Основная навигация' }, navLinks), h('div', { class: 'header-search' }, search.form)),
      h('div', { class: 'header-actions' }, themeButton(), authArea, toggle)
    )
  );
}

function isActive(href) {
  if (href === '/') return currentPath === '/';
  return currentPath === href || currentPath.startsWith(href + '/');
}

/** Вызывается после каждой навигации: подсвечивает пункт меню, закрывает мобильное меню. */
export function onRouteChange(path) {
  currentPath = path;
  headerEl?.classList.remove('is-open');
  const toggle = headerEl?.querySelector('.menu-toggle');
  if (toggle && toggle.getAttribute('aria-expanded') === 'true') {
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Открыть меню');
    toggle.replaceChildren(icon('menu', { size: 20 }));
  }
  headerEl?.querySelectorAll('.nav a').forEach((a) => {
    if (isActive(a.dataset.nav)) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

export function renderFooter(el) {
  el.replaceChildren(
    h(
      'div',
      { class: 'container' },
      h(
        'div',
        { class: 'footer-grid' },
        h('div', null, h('a', { class: 'logo', href: '/' }, logoMark(), h('span', null, 'Game', h('em', null, 'Vault'))), h('p', { class: 'muted' }, 'Каталог игр для ПК с описаниями, системными требованиями, отзывами игроков и ссылками на официальные магазины.')),
        h('div', null, h('h4', null, 'Разделы'), h('ul', null, h('li', null, h('a', { href: '/games' }, 'Каталог игр')), h('li', null, h('a', { href: '/news' }, 'Новости')))),
        h('div', null, h('h4', null, 'Сообщество'), h('ul', null, h('li', null, h('a', { href: '/register' }, 'Регистрация')), h('li', null, h('a', { href: '/register/publisher' }, 'Для изданий и СМИ')), h('li', null, h('a', { href: '/login' }, 'Войти'))))
      ),
      h('p', { class: 'footer-note' }, `© ${new Date().getFullYear()} GameVault. Мы не храним и не распространяем игры — только ссылки на официальные магазины. Все названия и торговые марки принадлежат их владельцам.`)
    )
  );
}

export function initHeader(el) {
  headerEl = el;
  renderHeader();
  onUserChange(() => renderHeader());
}
