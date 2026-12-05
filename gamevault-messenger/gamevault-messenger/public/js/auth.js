// Экраны: вход, регистрация, восстановление пароля, подтверждение email, восстановление ключей.
import { h, clear, toast, icon } from './ui.js';
import { t } from './i18n.js';
import * as A from './api.js';
import { S, prefs } from './state.js';
import { importBackup } from './crypto.js';

const logo = () => h('img', { class: 'logo', src: '/icon.svg', alt: '' });

function shell(title, sub, ...content) {
  return h('main', { class: 'auth' }, h('div', { class: 'auth-card' }, logo(), h('h1', { text: title }), sub ? h('p', { class: 'hint', text: sub }) : null, ...content));
}
function field(label, input, err) {
  return h('label', { class: 'field' }, h('span', { text: label }), input, h('div', { class: 'err', text: err || '' }));
}
function showErrors(form, e) {
  for (const el of form.querySelectorAll('.err')) el.textContent = '';
  const inp = e.field && form.querySelector(`[name="${e.field}"]`);
  if (inp) inp.closest('.field').querySelector('.err').textContent = e.message;
  else form.querySelector('.formerr').textContent = e.message;
}
async function formToken() {
  try { return (await A.get('/auth/form-token')).token; } catch { return ''; }
}
function turnstileBox(form) {
  const key = S.config?.turnstileSiteKey;
  if (!key) return null;
  const box = h('div', { class: 'cf-turnstile', 'data-sitekey': key });
  const s = h('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js', async: true, defer: true });
  document.head.append(s);
  box.dataset.form = '1';
  return box;
}
const turnstileToken = (form) => form.querySelector('[name="cf-turnstile-response"]')?.value || '';

export function renderLogin(root, { onAuth, go, notice }) {
  const form = h('form', { novalidate: true, autocomplete: 'on' },
    notice ? h('div', { class: 'notice' }, notice) : null,
    field(t('Email или имя пользователя'), h('input', { name: 'login', autocomplete: 'username', required: true, autofocus: true })),
    field(t('Пароль'), h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
    h('input', { class: 'hp', name: 'homepage_url', tabindex: -1, autocomplete: 'off', 'aria-hidden': 'true' }),
    turnstileBox(),
    h('div', { class: 'err formerr', role: 'alert' }),
    h('button', { class: 'btn block', type: 'submit', text: t('Войти') }),
    h('div', { class: 'links' }, h('a', { href: '/forgot', onclick: (e) => { e.preventDefault(); go('/forgot'); } }, t('Забыли пароль?')), h('a', { href: '/register', onclick: (e) => { e.preventDefault(); go('/register'); } }, t('Создать аккаунт'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button'); btn.disabled = true;
    try {
      const d = Object.fromEntries(new FormData(form));
      const r = await A.post('/auth/login', { login: d.login, password: d.password, homepage_url: d.homepage_url, turnstile: turnstileToken(form) });
      await onAuth(r.user);
    } catch (err) {
      if (err.code === 'email_not_verified') form.querySelector('.formerr').append(err.message, ' ', h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); resend(form.login.value); } }, t('Отправить письмо ещё раз')));
      else showErrors(form, err);
    } finally { btn.disabled = false; }
  });
  async function resend(login) {
    try { await A.post('/auth/resend-verification', { email: login, ft: await formToken() }); toast(t('Если такой аккаунт есть, мы отправили письмо.')); } catch (e) { toast(e.message, { error: true }); }
  }
  clear(root).append(shell(t('Вход'), t('Сообщения защищены сквозным шифрованием'), form));
}

export async function renderRegister(root, { onAuth, go }) {
  const ft = await formToken();
  const form = h('form', { novalidate: true, autocomplete: 'on' },
    S.config.registrationEnabled ? null : h('div', { class: 'notice bad' }, t('Регистрация временно закрыта администратором.')),
    field(t('Имя пользователя'), h('input', { name: 'username', autocomplete: 'username', required: true, maxlength: 24, placeholder: 'alice_01' })),
    field(t('Отображаемое имя'), h('input', { name: 'displayName', autocomplete: 'name', maxlength: 40 })),
    field('Email', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true })),
    field(t('Пароль (не короче 10 символов)'), h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: 10 })),
    h('input', { class: 'hp', name: 'homepage_url', tabindex: -1, autocomplete: 'off', 'aria-hidden': 'true' }),
    turnstileBox(),
    h('div', { class: 'notice' }, icon('lock', 'ico'), ' ', t('Ключи шифрования создаются на вашем устройстве. Если вы потеряете все устройства и не сделаете резервную копию, старые сообщения восстановить нельзя.')),
    h('div', { class: 'err formerr', role: 'alert' }),
    h('button', { class: 'btn block', type: 'submit', text: t('Зарегистрироваться') }),
    h('div', { class: 'links' }, h('a', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, t('У меня уже есть аккаунт'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button'); btn.disabled = true;
    try {
      const d = Object.fromEntries(new FormData(form));
      const r = await A.post('/auth/register', { ...d, ft, turnstile: turnstileToken(form) });
      if (r.needsVerification) {
        clear(root).append(shell(t('Проверьте почту'), null, h('p', { text: t('Мы отправили письмо со ссылкой для подтверждения адреса. Перейдите по ссылке, затем войдите.') }), h('button', { class: 'btn block', onclick: () => go('/') }, t('Ко входу'))));
      } else await onAuth(r.user, { fresh: true });
    } catch (err) { showErrors(form, err); } finally { btn.disabled = false; }
  });
  clear(root).append(shell(t('Регистрация'), null, form));
}

export async function renderForgot(root, { go }) {
  const ft = await formToken();
  const form = h('form', { novalidate: true },
    S.config.mailEnabled ? null : h('div', { class: 'notice warn' }, t('На этом сервере не настроена почта. Ссылку для сброса пароля выдаёт администратор — обратитесь к нему.')),
    field('Email', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true })),
    h('input', { class: 'hp', name: 'homepage_url', tabindex: -1, autocomplete: 'off', 'aria-hidden': 'true' }),
    h('div', { class: 'err formerr' }), h('button', { class: 'btn block', type: 'submit', text: t('Отправить ссылку') }),
    h('div', { class: 'links' }, h('a', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, t('Назад ко входу'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const d = Object.fromEntries(new FormData(form));
      await A.post('/auth/forgot', { email: d.email, homepage_url: d.homepage_url, ft });
      clear(root).append(shell(t('Готово'), null, h('p', { text: t('Если такой аккаунт существует, мы отправили письмо со ссылкой для сброса пароля.') }), h('button', { class: 'btn block', onclick: () => go('/') }, t('Ко входу'))));
    } catch (err) { showErrors(form, err); }
  });
  clear(root).append(shell(t('Восстановление пароля'), null, form));
}

export function renderReset(root, { token, go }) {
  const form = h('form', { novalidate: true },
    h('div', { class: 'notice' }, t('Сброс пароля не затрагивает ключи шифрования: они хранятся только на ваших устройствах.')),
    field(t('Новый пароль'), h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: 10 })),
    h('div', { class: 'err formerr' }), h('button', { class: 'btn block', type: 'submit', text: t('Сохранить пароль') }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await A.post('/auth/reset', { token, password: form.password.value });
      toast(t('Пароль изменён. Войдите с новым паролем.')); go('/');
    } catch (err) { showErrors(form, err); }
  });
  clear(root).append(shell(t('Новый пароль'), null, form));
}

export async function renderVerify(root, { token, go }) {
  clear(root).append(shell(t('Подтверждение email'), null, h('div', { class: 'spinner' })));
  try {
    await A.post('/auth/verify-email', { token });
    clear(root).append(shell(t('Email подтверждён'), null, h('button', { class: 'btn block', onclick: () => go('/') }, t('Войти'))));
  } catch (e) {
    clear(root).append(shell(t('Не удалось подтвердить'), e.message, h('button', { class: 'btn block', onclick: () => go('/') }, t('Ко входу'))));
  }
}

/** На сервере есть ключ, а на этом устройстве его нет: восстановление из копии или сброс. */
export function renderKeyRestore(root, { onDone, onLogout }) {
  const pass = h('input', { type: 'password', name: 'pass', autocomplete: 'off' });
  const err = h('div', { class: 'err', role: 'alert' });
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', class: 'sr', onchange: async () => {
    const f = fileIn.files[0]; if (!f) return;
    await run(await f.text());
  } });
  async function run(text) {
    err.textContent = '';
    try {
      const records = await importBackup(text, pass.value);
      await S.keystore.importRecords(records);
      await onDone();
    } catch (e) { err.textContent = e.message; }
  }
  const server = h('button', { class: 'btn block', type: 'button', onclick: async () => {
    try {
      const { backup } = await A.get('/key-backup');
      if (!backup) { err.textContent = t('На сервере нет резервной копии. Загрузите файл копии или сбросьте ключи.'); return; }
      await run(backup.blob);
    } catch (e) { err.textContent = e.message; }
  } }, t('Восстановить из копии на сервере'));
  clear(root).append(shell(t('Нужны ключи шифрования'), t('Этот аккаунт уже использует шифрование на другом устройстве. Чтобы читать сообщения здесь, введите парольную фразу резервной копии.'),
    field(t('Парольная фраза копии'), pass), err, server,
    h('button', { class: 'btn sec block', type: 'button', style: 'margin-top:8px', onclick: () => fileIn.click() }, t('Загрузить файл копии…')), fileIn,
    h('hr'), h('p', { class: 'hint', text: t('Если копии нет, можно создать новые ключи: собеседники получат предупреждение о смене ключа, а прежние сообщения останутся нечитаемыми.') }),
    h('button', { class: 'btn danger block', type: 'button', onclick: async () => {
      if (!confirm(t('Создать новые ключи? Старые сообщения станут нечитаемыми.'))) return;
      try { await S.messenger.resetKeys(); await onDone(); } catch (e) { err.textContent = e.message; }
    } }, t('Сбросить ключи')),
    h('button', { class: 'btn ghost block', type: 'button', onclick: onLogout }, t('Выйти'))));
}
