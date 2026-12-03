import { h, icon, plural, fmtDate, avatar } from '../dom.js';
import { api } from '../api.js';
import { state } from '../state.js';
import { renderProse } from '../prose.js';
import { img, gameCard, newsCard, breadcrumbs, platformTags, safetyBadge, starRow, toast, confirmDialog, setBusy, nextId } from '../ui.js';

const SYSREQ_ROWS = [
  ['os', 'ОС'],
  ['cpu', 'Процессор'],
  ['ram', 'Оперативная память'],
  ['gpu', 'Видеокарта'],
  ['storage', 'Место на диске'],
  ['notes', 'Примечание'],
];

const SAFETY_INFO = {
  verified: { cls: 'safety-ok', icon: 'shield-check', title: 'Метка проверки: проверено', text: 'Модератор убедился, что ссылки ниже ведут на официальные магазины или сайт разработчика.' },
  warning: { cls: 'safety-warn', icon: 'alert', title: 'Внимание', text: '' },
  unchecked: { cls: 'safety-muted', icon: 'help', title: 'Не проверено', text: 'Эта запись ещё не проходила проверку модератором. Переходите по ссылкам осторожно и сверяйте адрес сайта.' },
};

function safetyPanel(safety) {
  const info = SAFETY_INFO[safety.status] || SAFETY_INFO.unchecked;
  const body = safety.status === 'warning' ? safety.note || 'У модератора есть вопросы к источникам этой игры.' : info.text;
  return h(
    'div',
    { class: `safety ${info.cls}`, role: 'note' },
    icon(info.icon, { size: 22 }),
    h('p', null, h('strong', null, info.title), h('span', null, body), safety.status === 'verified' && safety.checkedAt ? h('span', null, ` Дата проверки: ${fmtDate(safety.checkedAt)}`) : null)
  );
}

function sysreqBlock(sysreq) {
  const cols = [['Минимальные', sysreq.min], ['Рекомендуемые', sysreq.rec]].filter(([, v]) => v && Object.keys(v).length);
  if (!cols.length) return h('p', { class: 'muted' }, 'Системные требования пока не указаны.');
  return h(
    'div',
    { class: 'sysreq' },
    cols.map(([title, data]) =>
      h('div', null, h('h3', null, title), h('dl', null, SYSREQ_ROWS.filter(([k]) => data[k]).map(([k, label]) => h('div', { class: 'r' }, h('dt', null, label), h('dd', null, data[k])))))
    )
  );
}

function openLightbox(shots, start, title) {
  let i = start;
  const image = h('img', { alt: '', referrerpolicy: 'no-referrer' });
  const count = h('div', { class: 'lb-count', 'aria-live': 'polite' });
  const show = (n) => {
    i = (n + shots.length) % shots.length;
    image.classList.remove('is-broken');
    image.src = shots[i];
    image.alt = `${title} — скриншот ${i + 1} из ${shots.length}`;
    count.textContent = `${i + 1} / ${shots.length}`;
  };
  const close = () => dlg.close();
  const many = shots.length > 1;
  const stage = h(
    'div',
    { class: 'lightbox-stage', onclick: (e) => { if (e.target === stage) close(); } },
    image,
    h('button', { class: 'lb-btn lb-close', type: 'button', 'aria-label': 'Закрыть', onclick: close }, icon('x', { size: 22 })),
    many ? h('button', { class: 'lb-btn lb-prev', type: 'button', 'aria-label': 'Предыдущий скриншот', onclick: () => show(i - 1) }, icon('chevron-left', { size: 24 })) : null,
    many ? h('button', { class: 'lb-btn lb-next', type: 'button', 'aria-label': 'Следующий скриншот', onclick: () => show(i + 1) }, icon('chevron-right', { size: 24 })) : null,
    count
  );
  const dlg = h('dialog', { class: 'lightbox', 'aria-label': `Скриншоты: ${title}` }, stage);
  dlg.addEventListener('keydown', (e) => {
    if (!many) return;
    if (e.key === 'ArrowLeft') show(i - 1);
    if (e.key === 'ArrowRight') show(i + 1);
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  show(start);
  dlg.showModal();
}

// ---------- Отзывы ----------
function reviewsSection(game, refreshGame) {
  const slug = game.slug;
  const box = h('div');
  let rating = game.rating;
  let myReview = game.myReview;
  let sort = 'new';
  let page = 1;
  let seq = 0;
  const listEl = h('div');
  const moreWrap = h('div', { class: 'empty-actions' });
  const summaryEl = h('div', { class: 'reviews-top' });
  const formEl = h('div');

  function renderSummary() {
    const total = rating.count;
    const rows = [5, 4, 3, 2, 1].map((n) => {
      const pct = total ? Math.round((rating.distribution[n] / total) * 100) : 0;
      const bar = h('div', { class: 'dist-bar' }, h('i'));
      bar.firstChild.style.setProperty('--p', String(pct));
      return h('div', { class: 'dist-row' }, h('span', null, `${n}★`), bar, h('span', null, String(rating.distribution[n])));
    });
    summaryEl.replaceChildren(
      h(
        'div',
        { class: 'rating-big' },
        h('span', { class: 'num' }, rating.average == null ? '—' : rating.average.toFixed(1).replace('.', ',')),
        h('div', null, starRow(rating.average, 20), h('div', { class: 'muted' }, total ? `${total} ${plural(total, ['оценка', 'оценки', 'оценок'])}` : 'Пока нет оценок'))
      ),
      h('div', { class: 'dist', 'aria-label': 'Распределение оценок' }, rows)
    );
  }

  function renderForm() {
    if (!state.user) {
      const next = encodeURIComponent(location.pathname + '#reviews');
      formEl.replaceChildren(
        h('div', { class: 'notice' }, icon('info', { size: 20 }), h('p', null, h('a', { href: `/login?next=${next}` }, 'Войдите'), ' или ', h('a', { href: '/register' }, 'зарегистрируйтесь'), ', чтобы оставить отзыв и оценку.'))
      );
      return;
    }
    const name = nextId('rating');
    const errEl = h('p', { class: 'field-error', role: 'alert', hidden: true });
    const stars = h('div', { class: 'stars-input', role: 'radiogroup', 'aria-labelledby': name + '-l' });
    for (let n = 5; n >= 1; n--) {
      stars.append(
        h('input', { type: 'radio', class: 'visually-hidden', name, id: `${name}-${n}`, value: String(n), checked: myReview?.rating === n }),
        h('label', { for: `${name}-${n}`, title: `${n} из 5` }, icon('star-fill', { size: 30 }), h('span', { class: 'visually-hidden' }, `${n} из 5`))
      );
    }
    const area = h('textarea', { class: 'input textarea', id: name + '-body', rows: 5, maxlength: 2000, placeholder: 'Что понравилось, а что нет? Как работает игра на вашем ПК?', 'aria-describedby': name + '-hint ' + name + '-berr' });
    area.value = myReview?.body || '';
    const bodyErr = h('p', { class: 'field-error', id: name + '-berr', role: 'alert', hidden: true });
    const count = h('div', { class: 'counter', 'aria-hidden': 'true' });
    const upd = () => { count.textContent = `${area.value.length} / 2000`; };
    area.addEventListener('input', () => { upd(); bodyErr.hidden = true; });
    upd();
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, myReview ? 'Сохранить изменения' : 'Опубликовать отзыв');
    const form = h(
      'form',
      { class: 'review-form', novalidate: true },
      h('h3', null, myReview ? 'Ваш отзыв' : 'Оставить отзыв'),
      h('div', { class: 'field' }, h('span', { class: 'label', id: name + '-l' }, 'Ваша оценка'), stars, errEl),
      h('div', { class: 'field' }, h('label', { for: name + '-body' }, 'Отзыв'), area, count, h('p', { class: 'field-hint', id: name + '-hint' }, 'От 10 символов. Ссылки и контакты в отзывах запрещены.'), bodyErr),
      h('div', { class: 'form-actions' }, submit, myReview ? h('button', { class: 'btn btn-danger', type: 'button', onclick: () => removeReview(myReview.id, true) }, icon('trash', { size: 16 }), 'Удалить') : null)
    );
    stars.addEventListener('change', () => { errEl.hidden = true; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const picked = form.querySelector(`input[name="${name}"]:checked`);
      let bad = false;
      if (!picked) { errEl.textContent = 'Поставьте оценку от 1 до 5.'; errEl.hidden = false; bad = true; }
      const body = area.value.trim();
      if (body.length < 10) { bodyErr.textContent = 'Напишите хотя бы 10 символов.'; bodyErr.hidden = false; bad = true; }
      if (bad) return;
      setBusy(submit, true);
      try {
        await api('POST', `/games/${encodeURIComponent(slug)}/reviews`, { rating: Number(picked.value), body });
        toast(myReview ? 'Отзыв обновлён' : 'Спасибо! Ваш отзыв опубликован', 'success');
        await refresh();
      } catch (err) {
        if (err.status === 401) { toast('Сессия истекла — войдите снова.', 'error'); return; }
        if (err.field === 'rating') { errEl.textContent = err.message; errEl.hidden = false; }
        else { bodyErr.textContent = err.message; bodyErr.hidden = false; }
      } finally {
        setBusy(submit, false);
      }
    });
    formEl.replaceChildren(form);
  }

  async function removeReview(id, own) {
    const ok = await confirmDialog({ title: 'Удалить отзыв?', text: own ? 'Ваш отзыв и оценка будут удалены без возможности восстановления.' : 'Отзыв будет удалён без возможности восстановления.', confirmText: 'Удалить', danger: true });
    if (!ok) return;
    try {
      await api('DELETE', `/reviews/${id}`);
      toast('Отзыв удалён', 'success');
      await refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function reviewItem(r) {
    const canDelete = r.mine || state.user?.role === 'admin';
    return h(
      'article',
      { class: 'review' },
      avatar(r.author),
      h(
        'div',
        null,
        h('div', { class: 'review-head' }, h('strong', null, r.author, r.mine ? ' (вы)' : ''), starRow(r.rating, 14), h('time', { datetime: r.createdAt }, fmtDate(r.createdAt)), r.edited ? h('span', { class: 'edited' }, '· изменён') : null),
        h('p', null, r.body),
        canDelete && !r.mine ? h('div', { class: 'review-actions' }, h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: () => removeReview(r.id, false) }, icon('trash', { size: 14 }), 'Удалить (модерация)')) : null
      )
    );
  }

  async function loadList({ reset }) {
    const mine = ++seq;
    if (reset) { page = 1; }
    let data;
    try {
      data = await api('GET', `/games/${encodeURIComponent(slug)}/reviews?sort=${sort}&page=${page}&limit=10`);
    } catch (e) {
      if (mine === seq) listEl.replaceChildren(h('p', { class: 'muted' }, e.message));
      return;
    }
    if (mine !== seq) return;
    if (reset) listEl.replaceChildren();
    if (!data.total) {
      listEl.replaceChildren(h('p', { class: 'muted' }, 'Отзывов пока нет — станьте первым.'));
      moreWrap.replaceChildren();
      return;
    }
    listEl.append(...data.items.map(reviewItem));
    moreWrap.replaceChildren();
    if (data.page < data.pages) {
      const more = h('button', { class: 'btn', type: 'button' }, `Показать ещё (${data.total - listEl.childElementCount})`);
      more.addEventListener('click', async () => {
        setBusy(more, true);
        page += 1;
        await loadList({ reset: false });
      });
      moreWrap.append(more);
    }
  }

  async function refresh() {
    const fresh = await refreshGame();
    rating = fresh.rating;
    myReview = fresh.myReview;
    renderSummary();
    renderForm();
    await loadList({ reset: true });
  }

  const sortSel = h('select', { class: 'select', 'aria-label': 'Сортировка отзывов' }, h('option', { value: 'new' }, 'Сначала новые'), h('option', { value: 'high' }, 'Сначала высокие оценки'), h('option', { value: 'low' }, 'Сначала низкие оценки'));
  sortSel.addEventListener('change', () => { sort = sortSel.value; loadList({ reset: true }); });

  renderSummary();
  renderForm();
  box.append(summaryEl, formEl, h('div', { class: 'review-sort' }, h('h3', null, 'Отзывы игроков'), sortSel), listEl, moreWrap);
  loadList({ reset: true });
  return box;
}

// ---------- Страница ----------
export async function gamePage({ params }) {
  const slug = params.slug;
  const g = await api('GET', `/games/${encodeURIComponent(slug)}`);
  const refreshGame = () => api('GET', `/games/${encodeURIComponent(slug)}`);

  const reviewsCount = g.rating.count;
  const buy = h(
    'div',
    { class: 'buy' },
    h('h2', null, 'Где купить'),
    g.links.length
      ? h('div', { class: 'store-list' }, g.links.map((l, i) => h('a', { class: 'btn ' + (i === 0 ? 'btn-primary' : ''), href: l.url, target: '_blank', rel: 'noopener noreferrer nofollow' }, l.label, icon('external', { size: 16 }))))
      : h('p', { class: 'muted' }, 'Ссылки на магазины пока не добавлены.'),
    g.links.length ? h('p', { class: 'store-note' }, 'Ссылки ведут на сторонние сайты. Цены и наличие проверяйте в магазине.') : null
  );

  const hero = h(
    'div',
    { class: 'game-hero' },
    h('div', { class: 'game-cover' }, img(g.coverUrl, `Обложка игры ${g.title}`, { loading: 'eager' })),
    h(
      'div',
      { class: 'game-info' },
      h('h1', null, g.title),
      h('div', { class: 'rating-big' }, starRow(g.rating.average, 22), g.rating.average != null ? h('span', { class: 'num' }, g.rating.average.toFixed(1).replace('.', ',')) : null, h('a', { href: '#reviews', class: 'muted' }, reviewsCount ? `${reviewsCount} ${plural(reviewsCount, ['отзыв', 'отзыва', 'отзывов'])}` : 'Нет отзывов')),
      g.genres.length ? h('div', { class: 'chips' }, g.genres.map((x) => h('a', { class: 'chip', href: `/games?genre=${x.slug}` }, x.name))) : null,
      h(
        'dl',
        { class: 'meta-list' },
        h('dt', null, 'Разработчик'),
        h('dd', null, g.developer),
        g.publisherName && g.publisherName !== g.developer ? [h('dt', null, 'Издатель'), h('dd', null, g.publisherName)] : null,
        g.releaseDate ? [h('dt', null, 'Дата выхода'), h('dd', null, fmtDate(g.releaseDate))] : null,
        h('dt', null, 'Платформы'),
        h('dd', null, platformTags(g.platforms)),
        h('dt', null, 'Проверка'),
        h('dd', null, safetyBadge(g.safety.status))
      ),
      safetyPanel(g.safety),
      buy
    )
  );

  const sections = [];
  sections.push(h('section', { class: 'section' }, h('h2', null, 'О игре'), g.shortDesc ? h('p', { class: 'lead' }, g.shortDesc) : null, renderProse(g.description)));
  if (g.screenshots.length) {
    sections.push(
      h(
        'section',
        { class: 'section' },
        h('h2', null, 'Скриншоты'),
        h('div', { class: 'gallery' }, g.screenshots.map((src, i) => h('button', { type: 'button', 'aria-label': `Открыть скриншот ${i + 1} из ${g.screenshots.length}`, onclick: () => openLightbox(g.screenshots, i, g.title) }, img(src, '')))
        )
      )
    );
  }
  sections.push(h('section', { class: 'section' }, h('h2', null, 'Системные требования'), sysreqBlock(g.sysreq)));
  sections.push(h('section', { class: 'section', id: 'reviews' }, h('h2', null, 'Отзывы и рейтинг'), h('div', { class: 'panel' }, reviewsSection(g, refreshGame))));
  if (g.news.length) {
    sections.push(h('section', { class: 'section' }, h('h2', null, 'Новости об игре'), h('div', { class: 'grid grid-news' }, g.news.map(newsCard))));
  }
  if (g.similar.length) {
    sections.push(h('section', { class: 'section' }, h('h2', null, 'Похожие игры'), h('div', { class: 'grid' }, g.similar.map(gameCard))));
  }

  const node = h('div', { class: 'container' }, breadcrumbs([{ label: 'Главная', href: '/' }, { label: 'Каталог', href: '/games' }, { label: g.title }]), hero, sections);
  // Переход по якорю #reviews (после загрузки страницы)
  if (location.hash === '#reviews') setTimeout(() => document.getElementById('reviews')?.scrollIntoView(), 50);
  return { title: `${g.title} — системные требования, отзывы, где купить | GameVault`, node };
}
