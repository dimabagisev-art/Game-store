import { h, icon, plural } from '../dom.js';
import { api } from '../api.js';
import { createSearch } from '../search.js';
import { gameCard, newsCard, sectionHead, emptyState } from '../ui.js';
import { state } from '../state.js';

const stat = (n, label) => h('li', null, h('strong', null, n.toLocaleString('ru-RU')), h('span', null, label));

function feature(ic, title, text) {
  return h('div', { class: 'feature' }, h('div', { class: 'icon-box' }, icon(ic, { size: 22 })), h('h3', null, title), h('p', null, text));
}

export async function homePage() {
  const d = await api('GET', '/home');
  const s = d.stats;
  const search = createSearch({ large: true, placeholder: 'Название игры, разработчик или тема новости…' });

  const hero = h(
    'section',
    { class: 'hero' },
    h('div', { class: 'hero-bg', 'aria-hidden': 'true' }),
    h(
      'div',
      { class: 'container hero-inner' },
      h('span', { class: 'eyebrow' }, 'Каталог игр для ПК'),
      h('h1', null, 'Находите игры. ', h('span', { class: 'grad' }, 'Читайте новости.'), ' Покупайте безопасно.'),
      h('p', { class: 'lead' }, 'Описания, системные требования, отзывы игроков и ссылки только на официальные магазины — Steam, GOG, Epic Games Store, itch.io и другие.'),
      search.form,
      h('ul', { class: 'stats' }, stat(s.games, plural(s.games, ['игра', 'игры', 'игр']) + ' в каталоге'), s.news ? stat(s.news, plural(s.news, ['новость', 'новости', 'новостей'])) : null, s.reviews ? stat(s.reviews, plural(s.reviews, ['отзыв', 'отзыва', 'отзывов'])) : null, s.outlets ? stat(s.outlets, plural(s.outlets, ['издание', 'издания', 'изданий'])) : null)
    )
  );

  const sections = [];
  sections.push(
    h(
      'section',
      { class: 'section container' },
      sectionHead('Новые релизы', '/games?sort=new', 'Весь каталог →'),
      d.newGames.length
        ? h('div', { class: 'grid' }, d.newGames.map(gameCard))
        : emptyState({ iconName: 'gamepad', title: 'Каталог пока пуст', text: 'Игры появятся здесь, как только администратор их добавит.' })
    )
  );
  if (d.news.length) {
    sections.push(h('section', { class: 'section container' }, sectionHead('Свежие новости', '/news', 'Все новости →'), h('div', { class: 'grid grid-news' }, d.news.map(newsCard))));
  }
  if (d.topGames.length) {
    sections.push(h('section', { class: 'section container' }, sectionHead('Лучшие по оценкам игроков', '/games?sort=rating', 'Показать все →'), h('div', { class: 'grid' }, d.topGames.map(gameCard))));
  }
  sections.push(
    h(
      'section',
      { class: 'section container' },
      sectionHead('Почему GameVault'),
      h(
        'div',
        { class: 'features' },
        feature('shield-check', 'Только легальные источники', 'Ссылки ведут на официальные магазины. Домен каждой ссылки проверяется автоматически.'),
        feature('star', 'Честные отзывы', 'Один отзыв на игру от аккаунта. Ссылки и контакты в отзывах запрещены — спам не проходит.'),
        feature('news', 'Новости от проверенных изданий', 'Публиковать могут только СМИ, прошедшие модерацию. Источники и авторы всегда указаны.'),
        feature('gamepad', 'Системные требования', 'Минимальные и рекомендуемые характеристики — проверьте, потянет ли ваш ПК, до покупки.')
      )
    )
  );
  if (!state.user) {
    sections.push(
      h(
        'section',
        { class: 'section container' },
        h(
          'div',
          { class: 'cta' },
          h('div', null, h('h2', null, 'Вы представляете игровое издание?'), h('p', null, 'Зарегистрируйтесь как СМИ, пройдите быструю модерацию и публикуйте новости об играх прямо на GameVault.')),
          h('div', { class: 'empty-actions' }, h('a', { class: 'btn btn-primary btn-lg', href: '/register/publisher' }, 'Регистрация издания'), h('a', { class: 'btn btn-lg', href: '/register' }, 'Я игрок'))
        )
      )
    );
  }

  return { title: 'GameVault — каталог игр для ПК и игровые новости', node: h('div', null, hero, sections) };
}
