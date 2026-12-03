import { h, icon, fmtDate, plural } from './dom.js';

let uid = 0;
export const nextId = (p = 'id') => `${p}-${++uid}`;

// ---------- Уведомления ----------
export function toast(message, type = 'info', ms = 5000) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const ic = type === 'error' ? 'alert' : type === 'success' ? 'check' : 'info';
  const t = h(
    'div',
    { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' },
    icon(ic, { size: 18 }),
    h('span', null, message),
    h('button', { class: 'toast-close', type: 'button', 'aria-label': 'Закрыть уведомление', onclick: () => t.remove() }, icon('x', { size: 16 }))
  );
  box.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------- Диалоги ----------
function openDialog(dlg) {
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

export function confirmDialog({ title, text, confirmText = 'Подтвердить', danger = false }) {
  return new Promise((resolve) => {
    const titleId = nextId('dlg');
    const dlg = h(
      'dialog',
      { class: 'modal', 'aria-labelledby': titleId },
      h(
        'form',
        { method: 'dialog', class: 'modal-body' },
        h('h2', { id: titleId }, title),
        text ? h('p', null, text) : null,
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', value: 'cancel', type: 'submit' }, 'Отмена'),
          h('button', { class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), value: 'ok', type: 'submit' }, confirmText)
        )
      )
    );
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'));
    openDialog(dlg);
  });
}

/** Запрос текста (например, причины отказа). Возвращает строку или null. */
export function promptDialog({ title, text, label, confirmText = 'Отправить', min = 1, max = 300, danger = false }) {
  return new Promise((resolve) => {
    const titleId = nextId('dlg');
    const area = h('textarea', { class: 'textarea', id: nextId('ta'), rows: 3, maxlength: max });
    const err = h('p', { class: 'field-error', hidden: true });
    let result = null;
    const ok = h('button', {
      class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'),
      type: 'button',
      onclick: () => {
        const v = area.value.trim();
        if (v.length < min) {
          err.textContent = `Минимум ${min} симв.`;
          err.hidden = false;
          area.setAttribute('aria-invalid', 'true');
          area.focus();
          return;
        }
        result = v;
        dlg.close();
      },
    }, confirmText);
    const dlg = h(
      'dialog',
      { class: 'modal', 'aria-labelledby': titleId },
      h(
        'div',
        { class: 'modal-body' },
        h('h2', { id: titleId }, title),
        text ? h('p', null, text) : null,
        h('div', { class: 'field' }, h('label', { for: area.id }, label), area, err),
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => dlg.close() }, 'Отмена'), ok)
      )
    );
    dlg.addEventListener('close', () => resolve(result));
    openDialog(dlg);
    area.focus();
  });
}

// ---------- Кнопки ----------
export function setBusy(btn, busy) {
  if (!btn) return;
  btn.disabled = busy;
  btn.classList.toggle('is-loading', busy);
  if (busy) btn.setAttribute('aria-busy', 'true');
  else btn.removeAttribute('aria-busy');
}

// ---------- Поля форм ----------
export function field({ name, label, type = 'text', value = '', placeholder = '', autocomplete, hint, required = true, maxlength, textarea = false, rows = 4, inputmode, suffix, counter }) {
  const id = nextId(`f-${name}`);
  const attrs = { id, name, placeholder, maxlength, autocomplete, inputmode, 'aria-required': required ? 'true' : null };
  const input = textarea
    ? h('textarea', { ...attrs, class: 'input textarea', rows })
    : h('input', { ...attrs, class: 'input' + (suffix ? ' has-suffix' : ''), type });
  input.value = value ?? '';
  const err = h('p', { class: 'field-error', id: id + '-err', role: 'alert', hidden: true });
  const hintEl = hint ? h('p', { class: 'field-hint', id: id + '-hint' }, hint) : null;
  input.setAttribute('aria-describedby', [hintEl && id + '-hint', id + '-err'].filter(Boolean).join(' '));

  let counterEl = null;
  if (counter) {
    counterEl = h('div', { class: 'counter', 'aria-hidden': 'true' });
    const upd = () => {
      const n = input.value.length;
      counterEl.textContent = `${n} / ${counter}`;
      counterEl.classList.toggle('is-over', n > counter);
    };
    input.addEventListener('input', upd);
    upd();
  }

  const root = h(
    'div',
    { class: 'field' },
    h('label', { for: id }, label, required ? null : h('span', { class: 'optional' }, ' (необязательно)')),
    h('div', { class: 'input-wrap' }, input, suffix),
    counterEl,
    hintEl,
    err
  );
  const api = {
    root,
    input,
    get value() { return input.value; },
    set value(v) { input.value = v; if (counterEl) input.dispatchEvent(new Event('input')); },
    setError(msg) {
      err.textContent = msg;
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
    },
    clearError() {
      err.hidden = true;
      err.textContent = '';
      input.removeAttribute('aria-invalid');
    },
  };
  input.addEventListener('input', () => api.clearError());
  return api;
}

export function passwordField(opts) {
  let shown = false;
  const toggle = h('button', { class: 'input-suffix', type: 'button', 'aria-label': 'Показать пароль', 'aria-pressed': 'false' }, icon('eye'));
  const f = field({ ...opts, type: 'password', suffix: toggle });
  toggle.addEventListener('click', () => {
    shown = !shown;
    f.input.type = shown ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(shown));
    toggle.setAttribute('aria-label', shown ? 'Скрыть пароль' : 'Показать пароль');
    toggle.replaceChildren(icon(shown ? 'eye-off' : 'eye'));
  });
  return f;
}

export function strengthMeter(input) {
  const meter = h('div', { class: 'meter', 'data-level': '0', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
  const label = h('div', { class: 'meter-label', 'aria-live': 'polite' });
  const names = ['', 'Слабый пароль', 'Средний пароль', 'Хороший пароль', 'Надёжный пароль'];
  const update = () => {
    const v = input.value;
    let s = 0;
    if (v.length >= 8) s++;
    if (v.length >= 12) s++;
    if (/[a-zа-я]/.test(v) && /[A-ZА-Я]/.test(v)) s++;
    if (/\d/.test(v) && /[^\w\s]/.test(v)) s++;
    else if (/\d/.test(v) || /[^\w\s]/.test(v)) s += v.length >= 10 ? 1 : 0;
    s = v ? Math.max(1, Math.min(4, s)) : 0;
    if (v.length < 8 && v) s = 1;
    meter.dataset.level = String(s);
    label.textContent = names[s];
  };
  input.addEventListener('input', update);
  return h('div', null, meter, label);
}

/** Показывает ошибку API: у нужного поля, если оно известно, иначе в общем блоке. Возвращает true, если поле найдено. */
export function showApiError(err, fields, box) {
  const f = err.field && fields[err.field];
  if (f) {
    f.setError(err.message);
    f.input.focus();
    return true;
  }
  if (box) {
    box.textContent = err.message;
    box.hidden = false;
    box.focus?.();
  } else toast(err.message, 'error');
  return false;
}

// ---------- Бейджи ----------
const SAFETY = {
  verified: { cls: 'badge-ok', icon: 'shield-check', label: 'Проверено' },
  warning: { cls: 'badge-warn', icon: 'alert', label: 'Внимание' },
  unchecked: { cls: 'badge-muted', icon: 'help', label: 'Не проверено' },
};
export function safetyBadge(status) {
  const s = SAFETY[status] || SAFETY.unchecked;
  return h('span', { class: `badge ${s.cls}` }, icon(s.icon, { size: 14 }), s.label);
}

export function ratingBadge(avg, count) {
  if (avg == null) return h('span', { class: 'muted' }, 'Нет оценок');
  return h('span', { class: 'rating', title: `${count} ${plural(count, ['оценка', 'оценки', 'оценок'])}` }, icon('star-fill', { size: 14 }), h('strong', null, Number(avg).toFixed(1).replace('.', ',')), h('span', null, `(${count})`));
}

export function starRow(avg, size = 20) {
  const full = avg == null ? 0 : Math.round(avg);
  const row = h('span', { class: 'star-row', role: 'img', 'aria-label': avg == null ? 'Нет оценок' : `Оценка ${avg} из 5` });
  for (let i = 1; i <= 5; i++) row.append(h('span', { class: i <= full ? '' : 'off' }, icon('star-fill', { size })));
  return row;
}

const PLATFORM_NAMES = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };
export function platformTags(p) {
  return h('span', { class: 'platforms' }, Object.keys(PLATFORM_NAMES).filter((k) => p[k]).map((k) => h('span', { class: 'chip' }, PLATFORM_NAMES[k])));
}

// ---------- Картинки ----------
export function img(src, alt = '', extra = {}) {
  return h('img', { src, alt, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', ...extra });
}
// Битая внешняя картинка не должна показывать «сломанный» значок: прячем её, под ней остаётся градиент.
document.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement) e.target.classList.add('is-broken'); }, true);

// ---------- Карточки ----------
export function gameCard(g) {
  const safetyShown = g.safety === 'verified' || g.safety === 'warning';
  return h(
    'a',
    { class: 'card game-card', href: `/games/${g.slug}` },
    h('div', { class: 'thumb' }, img(g.coverUrl), safetyShown ? safetyBadge(g.safety) : null),
    h(
      'div',
      { class: 'card-body' },
      h('h3', { class: 'card-title' }, g.title),
      h('p', { class: 'card-sub' }, g.developer),
      g.genres?.length ? h('div', { class: 'chips' }, g.genres.slice(0, 3).map((x) => h('span', { class: 'chip' }, x.name))) : null,
      h('div', { class: 'card-meta' }, ratingBadge(g.rating, g.ratingCount), platformTags(g.platforms))
    )
  );
}

export function newsCard(n) {
  return h(
    'a',
    { class: 'card news-card', href: `/news/${n.slug}` },
    h('div', { class: 'thumb' }, n.coverUrl ? img(n.coverUrl) : h('div', { class: 'thumb-ph' }, icon('news', { size: 40 }))),
    h(
      'div',
      { class: 'card-body' },
      h('div', { class: 'card-sub' }, `${n.outlet.name} · ${fmtDate(n.publishedAt)}`),
      h('h3', { class: 'card-title' }, n.title),
      h('p', { class: 'card-text' }, n.summary),
      n.game ? h('div', { class: 'chips' }, h('span', { class: 'chip' }, icon('gamepad', { size: 12 }), n.game.title)) : null
    )
  );
}

export function skeletonGrid(n = 8, cls = '') {
  return h(
    'div',
    { class: `grid ${cls}`.trim(), 'aria-hidden': 'true' },
    Array.from({ length: n }, () => h('div', { class: 'skeleton-card' }, h('div', { class: 'sk sk-thumb' }), h('div', { class: 'sk sk-line' }), h('div', { class: 'sk sk-line short' })))
  );
}

export function emptyState({ iconName = 'search', title, text, actions = [] }) {
  return h(
    'div',
    { class: 'empty' },
    icon(iconName, { size: 44 }),
    h('h3', null, title),
    text ? h('p', null, text) : null,
    actions.length ? h('div', { class: 'empty-actions' }, actions) : null
  );
}

export function errorState(err, onRetry) {
  return emptyState({
    iconName: 'alert',
    title: 'Что-то пошло не так',
    text: err?.message || 'Не удалось загрузить данные.',
    actions: onRetry ? [h('button', { class: 'btn btn-primary', type: 'button', onclick: onRetry }, 'Повторить')] : [],
  });
}

export function sectionHead(title, linkHref, linkText) {
  return h('div', { class: 'section-head' }, h('h2', null, title), linkHref ? h('a', { href: linkHref }, linkText) : null);
}

export function breadcrumbs(items) {
  return h(
    'ol',
    { class: 'breadcrumbs', 'aria-label': 'Навигационная цепочка' },
    items.map((it, i) =>
      h('li', i === items.length - 1 ? { 'aria-current': 'page' } : null, it.href && i < items.length - 1 ? h('a', { href: it.href }, it.label) : it.label)
    )
  );
}

// ---------- Пагинация ----------
export function pagination({ page, pages, onPage }) {
  if (pages <= 1) return h('span');
  const set = new Set([1, pages, page, page - 1, page + 1]);
  if (page <= 3) [2, 3, 4].forEach((x) => set.add(x));
  if (page >= pages - 2) [pages - 1, pages - 2, pages - 3].forEach((x) => set.add(x));
  const nums = [...set].filter((x) => x >= 1 && x <= pages).sort((a, b) => a - b);
  const items = [];
  const btn = (label, p, opts = {}) =>
    h('button', { type: 'button', disabled: opts.disabled, 'aria-label': opts.aria, 'aria-current': opts.current ? 'page' : null, onclick: () => onPage(p) }, label);
  items.push(btn(icon('chevron-left'), page - 1, { disabled: page <= 1, aria: 'Предыдущая страница' }));
  let prev = 0;
  for (const n of nums) {
    if (n - prev > 1) items.push(h('span', { class: 'gap', 'aria-hidden': 'true' }, '…'));
    items.push(btn(String(n), n, { current: n === page, aria: `Страница ${n}` }));
    prev = n;
  }
  items.push(btn(icon('chevron-right'), page + 1, { disabled: page >= pages, aria: 'Следующая страница' }));
  return h('nav', { class: 'pagination', 'aria-label': 'Страницы' }, items);
}
