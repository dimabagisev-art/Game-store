import { h, icon } from '../dom.js';
import { api } from '../api.js';
import { state, setUser } from '../state.js';
import { navigate } from '../router.js';
import { field, passwordField, strengthMeter, setBusy, showApiError, toast, nextId } from '../ui.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const MIN_FORM_AGE_MS = 2700; // сервер отвергает формы, отправленные быстрее 2,5 с — подождём сами, а не покажем ошибку человеку

/** Разрешаем возвращаться только на страницы этого же сайта (защита от open redirect). */
function safeNext(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  if (/^\/(login|register)/.test(raw)) return '/';
  return raw;
}

// ---------- Защита от ботов на форме ----------
let turnstilePromise = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!turnstilePromise) {
    turnstilePromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = () => resolve(window.turnstile);
      s.onerror = () => { turnstilePromise = null; reject(new Error('turnstile')); };
      document.head.append(s);
    });
  }
  return turnstilePromise;
}

/**
 * Невидимая ловушка для ботов + токен формы + (если настроено) Cloudflare Turnstile.
 * guard.payload() возвращает поля для отправки; guard.reset() вызывается после неудачной отправки.
 */
function createBotGuard() {
  const hpId = nextId('hp');
  const honeypot = h('input', { type: 'text', name: 'homepage_url', id: hpId, tabindex: '-1', autocomplete: 'off' });
  const hpWrap = h('div', { class: 'hp', 'aria-hidden': 'true' }, h('label', { for: hpId }, 'Не заполняйте это поле'), honeypot);

  let ft = '';
  let issuedAt = 0;
  let tsToken = '';
  let tsWidget = null;
  const tsBox = state.config.turnstileSiteKey ? h('div', { class: 'turnstile' }) : null;
  const tsErr = h('p', { class: 'field-error', role: 'alert', hidden: true });

  async function fetchToken() {
    try {
      const r = await api('GET', '/auth/form-token');
      ft = r.token;
      issuedAt = Date.now();
    } catch {
      ft = '';
    }
  }
  fetchToken();

  if (tsBox) {
    loadTurnstile()
      .then((ts) => {
        tsWidget = ts.render(tsBox, {
          sitekey: state.config.turnstileSiteKey,
          theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
          language: 'ru',
          callback: (t) => { tsToken = t; tsErr.hidden = true; },
          'expired-callback': () => { tsToken = ''; },
          'error-callback': () => { tsToken = ''; },
        });
      })
      .catch(() => { tsErr.textContent = 'Не удалось загрузить проверку «Я не робот». Отключите блокировщики рекламы и обновите страницу.'; tsErr.hidden = false; });
  }

  return {
    node: h('div', null, hpWrap, tsBox, tsBox ? tsErr : null),
    /** Готовит данные для отправки. Возвращает null, если проверку «Я не робот» ещё не прошли. */
    async payload({ wait = true } = {}) {
      if (tsBox && !tsToken) {
        tsErr.textContent = 'Подтвердите, что вы не робот.';
        tsErr.hidden = false;
        return null;
      }
      if (!ft || Date.now() - issuedAt > 5 * 3600_000) await fetchToken();
      const pause = wait ? MIN_FORM_AGE_MS - (Date.now() - issuedAt) : 0;
      if (pause > 0) await sleep(pause);
      return { homepage_url: honeypot.value, ft, turnstile: tsToken || undefined };
    },
    async reset() {
      tsToken = '';
      if (tsWidget != null && window.turnstile) window.turnstile.reset(tsWidget);
      await fetchToken();
    },
  };
}

// ---------- Общие куски ----------
function authTabs(active) {
  return h(
    'nav',
    { class: 'tabs', 'aria-label': 'Тип аккаунта' },
    h('a', { href: '/register', 'aria-current': active === 'user' ? 'page' : null }, 'Я игрок'),
    h('a', { href: '/register/publisher', 'aria-current': active === 'publisher' ? 'page' : null }, 'Я представляю издание')
  );
}

function formErrorBox() {
  return h('div', { class: 'form-error', role: 'alert', tabindex: '-1', hidden: true });
}

function finishAuth(user, nextUrl, message) {
  setUser(user);
  toast(message, 'success');
  navigate(nextUrl);
}

// ---------- Вход ----------
export async function loginPage({ query }) {
  if (state.user) return { redirect: '/account' };
  const next = safeNext(query.next);
  const guard = createBotGuard();
  const fLogin = field({ name: 'login', label: 'Email или имя пользователя', autocomplete: 'username', maxlength: 254 });
  const fPass = passwordField({ name: 'password', label: 'Пароль', autocomplete: 'current-password', maxlength: 200 });
  const errBox = formErrorBox();
  const submit = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Войти');

  const form = h('form', { novalidate: true }, errBox, fLogin.root, fPass.root, guard.node, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    [fLogin, fPass].forEach((f) => f.clearError());
    let bad = false;
    if (!fLogin.value.trim()) { fLogin.setError('Введите email или имя пользователя.'); bad = true; }
    if (!fPass.value) { fPass.setError('Введите пароль.'); bad = true; }
    if (bad) return (fLogin.value.trim() ? fPass : fLogin).input.focus();
    setBusy(submit, true);
    try {
      const extra = await guard.payload({ wait: false });
      if (!extra) return;
      const r = await api('POST', '/auth/login', { login: fLogin.value.trim(), password: fPass.value, ...extra });
      finishAuth(r.user, next, `Добро пожаловать, ${r.user.username}!`);
    } catch (err) {
      showApiError(err, {}, errBox);
      fPass.value = '';
      await guard.reset();
    } finally {
      setBusy(submit, false);
    }
  });

  return {
    title: 'Вход | GameVault',
    node: h(
      'div',
      { class: 'container auth-wrap' },
      h(
        'div',
        { class: 'auth-card' },
        h('h1', null, 'Вход в аккаунт'),
        h('p', { class: 'sub' }, 'Войдите, чтобы оставлять отзывы и оценки.'),
        form,
        h('p', { class: 'auth-foot' }, 'Нет аккаунта? ', h('a', { href: '/register' }, 'Зарегистрироваться'))
      )
    ),
  };
}

// ---------- Регистрация игрока ----------
function commonFields() {
  const username = field({ name: 'username', label: 'Имя пользователя', autocomplete: 'username', maxlength: 24, hint: '3–24 символа: латинские буквы, цифры, «_» и «-». Оно будет видно в отзывах.' });
  const email = field({ name: 'email', label: 'Email', type: 'email', autocomplete: 'email', maxlength: 254, inputmode: 'email' });
  const password = passwordField({ name: 'password', label: 'Пароль', autocomplete: 'new-password', maxlength: 72, hint: 'Минимум 8 символов. Не используйте простые пароли вроде «12345678».' });
  const meter = strengthMeter(password.input);
  password.root.insertBefore(meter, password.root.querySelector('.field-hint'));
  const confirm = passwordField({ name: 'confirm', label: 'Повторите пароль', autocomplete: 'new-password', maxlength: 72 });
  return { username, email, password, confirm };
}

function validateCommon(f) {
  let first = null;
  const fail = (field, msg) => { field.setError(msg); first ||= field; };
  const u = f.username.value.trim();
  if (u.length < 3 || u.length > 24) fail(f.username, 'Имя пользователя: от 3 до 24 символов.');
  else if (!/^[A-Za-z0-9_-]+$/.test(u)) fail(f.username, 'Только латинские буквы, цифры, «_» и «-».');
  if (!EMAIL_RE.test(f.email.value.trim())) fail(f.email, 'Введите корректный email.');
  if (f.password.value.length < 8) fail(f.password, 'Пароль: минимум 8 символов.');
  else if (f.password.value !== f.confirm.value) fail(f.confirm, 'Пароли не совпадают.');
  return first;
}

export async function registerPage({ query }) {
  if (state.user) return { redirect: '/account' };
  const next = safeNext(query.next);
  const guard = createBotGuard();
  const f = commonFields();
  const errBox = formErrorBox();
  const submit = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Создать аккаунт');
  const form = h('form', { novalidate: true }, errBox, f.username.root, f.email.root, f.password.root, f.confirm.root, guard.node, submit);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    Object.values(f).forEach((x) => x.clearError());
    const first = validateCommon(f);
    if (first) return first.input.focus();
    setBusy(submit, true);
    try {
      const extra = await guard.payload();
      if (!extra) return;
      const r = await api('POST', '/auth/register', { username: f.username.value.trim(), email: f.email.value.trim(), password: f.password.value, ...extra });
      finishAuth(r.user, next, 'Аккаунт создан. Добро пожаловать!');
    } catch (err) {
      showApiError(err, f, errBox);
      await guard.reset();
    } finally {
      setBusy(submit, false);
    }
  });

  return {
    title: 'Регистрация | GameVault',
    node: h(
      'div',
      { class: 'container auth-wrap' },
      h(
        'div',
        { class: 'auth-card' },
        authTabs('user'),
        h('h1', null, 'Регистрация игрока'),
        h('p', { class: 'sub' }, 'Оценивайте игры и делитесь впечатлениями.'),
        form,
        h('p', { class: 'auth-foot' }, 'Уже есть аккаунт? ', h('a', { href: '/login' }, 'Войти'))
      )
    ),
  };
}

// ---------- Регистрация издания (СМИ) ----------
export async function registerPublisherPage() {
  if (state.user) return { redirect: '/account' };
  const guard = createBotGuard();
  const f = commonFields();
  const outletName = field({ name: 'outletName', label: 'Название издания', maxlength: 80, hint: 'Так оно будет отображаться под вашими новостями.' });
  const website = field({ name: 'website', label: 'Сайт издания', type: 'url', placeholder: 'https://', maxlength: 300, inputmode: 'url', hint: 'Только https://. Модератор проверит, что сайт действительно существует.' });
  const description = field({ name: 'description', label: 'Об издании', textarea: true, rows: 4, maxlength: 600, counter: 600, hint: 'От 20 символов: о чём пишете, кто в редакции, как давно существуете.' });
  const agreeBox = h('input', { type: 'checkbox', name: 'agree' });
  const agreeErr = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const errBox = formErrorBox();
  const submit = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'submit' }, 'Отправить заявку');

  const form = h(
    'form',
    { novalidate: true },
    errBox,
    h('fieldset', { class: 'group' }, h('legend', null, 'Ваше издание'), outletName.root, website.root, description.root),
    h('fieldset', { class: 'group' }, h('legend', null, 'Учётная запись представителя'), f.username.root, f.email.root, f.password.root, f.confirm.root),
    h('div', { class: 'field' }, h('label', { class: 'check' }, agreeBox, h('span', null, 'Подтверждаю, что представляю это издание и имею право публиковать материалы от его имени. Обязуюсь указывать источники и не публиковать спам.')), agreeErr),
    guard.node,
    submit
  );
  agreeBox.addEventListener('change', () => { agreeErr.hidden = true; });

  const all = { ...f, outletName, website, description };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    agreeErr.hidden = true;
    Object.values(all).forEach((x) => x.clearError());
    let first = null;
    const fail = (fld, msg) => { fld.setError(msg); first ||= fld; };
    const on = outletName.value.trim();
    if (on.length < 2) fail(outletName, 'Введите название издания (от 2 символов).');
    try {
      const u = new URL(website.value.trim());
      if (u.protocol !== 'https:') fail(website, 'Адрес сайта должен начинаться с https://');
    } catch {
      fail(website, 'Введите полный адрес сайта, например https://example.com');
    }
    if (description.value.trim().length < 20) fail(description, 'Расскажите об издании подробнее (от 20 символов).');
    const firstCommon = validateCommon(f);
    first ||= firstCommon;
    if (!agreeBox.checked) { agreeErr.textContent = 'Необходимо подтвердить это условие.'; agreeErr.hidden = false; first ||= { input: agreeBox }; }
    if (first) return first.input.focus();

    setBusy(submit, true);
    try {
      const extra = await guard.payload();
      if (!extra) return;
      const r = await api('POST', '/auth/register-publisher', {
        username: f.username.value.trim(), email: f.email.value.trim(), password: f.password.value,
        outletName: on, website: website.value.trim(), description: description.value.trim(), agree: true, ...extra,
      });
      finishAuth(r.user, '/publisher', 'Заявка отправлена на модерацию');
    } catch (err) {
      if (err.field === 'agree') { agreeErr.textContent = err.message; agreeErr.hidden = false; agreeBox.focus(); }
      else showApiError(err, all, errBox);
      await guard.reset();
    } finally {
      setBusy(submit, false);
    }
  });

  return {
    title: 'Регистрация издания | GameVault',
    node: h(
      'div',
      { class: 'container auth-wrap' },
      h(
        'div',
        { class: 'auth-card wide' },
        authTabs('publisher'),
        h('h1', null, 'Регистрация издания'),
        h('p', { class: 'sub' }, 'Публикуйте новости об играх на GameVault.'),
        h('div', { class: 'notice' }, icon('info', { size: 20 }), h('p', null, 'Заявку проверяет модератор. До одобрения аккаунт работает как обычный — публиковать новости можно только после подтверждения издания. Статус заявки виден в вашем кабинете.')),
        form,
        h('p', { class: 'auth-foot' }, 'Уже есть аккаунт? ', h('a', { href: '/login' }, 'Войти'))
      )
    ),
  };
}
