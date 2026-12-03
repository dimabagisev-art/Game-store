import { h, icon, debounce } from './dom.js';
import { api } from './api.js';
import { img, nextId } from './ui.js';
import { navigate } from './router.js';

/**
 * Поле поиска с подсказками (игры и новости). Клавиатура: ↑ ↓ — выбор, Enter — открыть, Esc — закрыть.
 * onSubmit(q) вызывается по Enter без выбранной подсказки.
 */
export function createSearch({ large = false, placeholder = 'Поиск игр и новостей…', value = '', onSubmit, suggestions = true } = {}) {
  const listId = nextId('suggest');
  const input = h('input', {
    type: 'search',
    name: 'q',
    maxlength: 100,
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder,
    'aria-label': 'Поиск',
    role: suggestions ? 'combobox' : null,
    'aria-expanded': suggestions ? 'false' : null,
    'aria-controls': suggestions ? listId : null,
    'aria-autocomplete': suggestions ? 'list' : null,
  });
  input.value = value;
  const list = h('div', { class: 'suggest', id: listId, role: 'listbox', 'aria-label': 'Подсказки', hidden: true });
  const submit = h('button', { class: 'search-btn', type: 'submit', 'aria-label': 'Найти' }, icon('search', { size: 20 }), large ? h('span', null, 'Найти') : null);
  const form = h('form', { class: 'search' + (large ? ' search-lg' : ''), role: 'search' }, h('div', { class: 'search-field' }, input, submit), suggestions ? list : null);

  let seq = 0;
  let active = -1;
  const options = () => [...list.querySelectorAll('[role="option"]')];

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function open() {
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function setActive(i) {
    const opts = options();
    opts.forEach((o, k) => o.setAttribute('aria-selected', String(k === i)));
    active = i;
    if (i >= 0) {
      input.setAttribute('aria-activedescendant', opts[i].id);
      opts[i].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function row(href, children, idx) {
    return h('a', { class: 'suggest-item', role: 'option', id: `${listId}-o${idx}`, 'aria-selected': 'false', href, onclick: () => { close(); } }, children);
  }

  async function load(q) {
    const mine = ++seq;
    let data;
    try {
      data = await api('GET', '/search?q=' + encodeURIComponent(q));
    } catch {
      if (mine === seq) close();
      return;
    }
    if (mine !== seq || document.activeElement !== input) return; // устаревший ответ или фокус уже ушёл
    list.replaceChildren();
    let idx = 0;
    if (data.games.length) {
      list.append(h('div', { class: 'suggest-group', role: 'presentation' }, 'Игры'));
      for (const g of data.games) {
        list.append(row(`/games/${g.slug}`, [img(g.coverUrl, '', { class: 'suggest-thumb' }), h('span', { class: 'suggest-text' }, h('strong', null, g.title), h('small', null, g.developer))], idx++));
      }
    }
    if (data.news.length) {
      list.append(h('div', { class: 'suggest-group', role: 'presentation' }, 'Новости'));
      for (const n of data.news) list.append(row(`/news/${n.slug}`, [icon('news', { size: 18 }), h('span', { class: 'suggest-text' }, h('strong', null, n.title))], idx++));
    }
    if (!idx) list.append(h('div', { class: 'suggest-empty', role: 'presentation' }, 'Ничего не найдено. Попробуйте другое слово.'));
    else list.append(h('a', { class: 'suggest-item suggest-all', role: 'option', id: `${listId}-o${idx}`, 'aria-selected': 'false', href: `/games?q=${encodeURIComponent(q)}`, onclick: close }, `Все результаты для «${q}»`));
    active = -1;
    open();
  }
  const debounced = debounce(load, 220);

  if (suggestions) {
    input.addEventListener('input', () => {
      const q = input.value.trim();
      if (q.length < 2) {
        debounced.cancel();
        seq++;
        close();
        return;
      }
      debounced(q);
    });
    input.addEventListener('keydown', (e) => {
      const opts = options();
      if (e.key === 'ArrowDown' && !list.hidden && opts.length) {
        e.preventDefault();
        setActive((active + 1) % opts.length);
      } else if (e.key === 'ArrowUp' && !list.hidden && opts.length) {
        e.preventDefault();
        setActive(active <= 0 ? opts.length - 1 : active - 1);
      } else if (e.key === 'Escape' && !list.hidden) {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter' && active >= 0 && !list.hidden) {
        e.preventDefault();
        const href = opts[active].getAttribute('href');
        close();
        navigate(href);
      }
    });
    // Закрываем список, когда фокус ушёл из поля поиска. mousedown на подсказке не должен отнимать фокус до клика.
    list.addEventListener('mousedown', (e) => e.preventDefault());
    input.addEventListener('blur', () => { debounced.cancel(); seq++; close(); });
    input.addEventListener('focus', () => { if (list.childElementCount && input.value.trim().length >= 2) open(); });
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    debounced.cancel();
    seq++;
    close();
    const q = input.value.trim();
    if (onSubmit) onSubmit(q);
    else navigate(q ? `/games?q=${encodeURIComponent(q)}` : '/games');
    input.blur();
  });

  return { form, input, close };
}
