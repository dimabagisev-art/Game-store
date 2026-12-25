// Витрина для тех, кто зашёл на сайт без аккаунта: что здесь можно делать и как начать играть.
import { h } from './ui.js';
import { t } from './i18n.js';

// Декоративная доска: расстановка из партии, ничего не запрашивает у сервера.
const POSITION = ['♜·♝♛♚·♞♜', '♟♟♟·♝♟♟♟', '··♞··♟··', '····♟···', '···♙♙···', '··♘··♘··', '♙♙♙··♙♙♙', '♖·♗♕♔♗·♖'];

function board() {
  const cells = [];
  POSITION.forEach((row, r) => [...row].forEach((ch, c) => {
    cells.push(h('i', { class: 'lb-sq ' + ((r + c) % 2 ? 'dark' : 'light') + (/[♙♖♘♗♕♔]/.test(ch) ? ' w' : ''), text: ch === '·' ? '' : ch }));
  }));
  return h('div', { class: 'lb-board', 'aria-hidden': 'true' }, cells);
}

const card = (emoji, title, text) => h('div', { class: 'lb-card' }, h('span', { class: 'lb-ico', text: emoji }), h('div', {}, h('b', { text: title }), h('p', { text })));

/** Панель слева от формы входа или регистрации. На странице регистрации кнопка не нужна. */
export function landingPanel({ go, cta = true } = {}) {
  return h('section', { class: 'landing', 'aria-label': t('О GameVault') },
    h('h2', { text: t('Играйте в шахматы и общайтесь в одном приложении') }),
    h('p', { class: 'lb-lead', text: t('Зарегистрируйтесь за минуту, найдите соперника или потренируйтесь с ботом. Рейтинг считается по системе Glicko, как на chess.com.') }),
    board(),
    h('div', { class: 'lb-cards' },
      card('♟', t('Checkmate Arena'), t('Рейтинговые партии: пуля, блиц, рапид и по переписке, с проверкой на честную игру.')),
      card('🤖', t('Тренировка с ботом'), t('Разные уровни, без рейтинга и без риска потерять очки.')),
      card('🎓', t('Школа и разбор партий'), t('Уроки, задачи и разбор ваших партий движком Stockfish.')),
      card('🔒', t('Мессенджер с шифрованием'), t('Личные чаты и звонки со сквозным шифрованием — прямо рядом с играми.'))),
    cta ? h('a', { class: 'btn lb-cta', href: '/register', onclick: (e) => { e.preventDefault(); go('/register'); }, text: t('Создать аккаунт и играть') }) : null,
    h('p', { class: 'hint', text: t('Чтобы играть с другими людьми, нужен аккаунт: так рейтинг и античит работают честно.') }));
}

/** Оборачивает уже отрисованный экран входа или регистрации в двухколоночную страницу. */
export function withLanding(root, opts) {
  const page = root.querySelector('.auth');
  if (!page || page.querySelector('.landing')) return;
  page.classList.add('has-landing');
  page.prepend(landingPanel(opts));
}
