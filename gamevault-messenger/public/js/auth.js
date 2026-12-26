// Экраны: вход, регистрация, восстановление пароля, подтверждение email, восстановление ключей.
import { h, clear, toast, icon } from './ui.js';
import { t, tr, getLang, setLang, LANGUAGES, getLocale } from './i18n.js';
import * as A from './api.js';
import {reportStatus} from './labels.js';
import { S, prefs } from './state.js';
import { importBackup } from './crypto.js';
import { acceptLabel, acceptError, legalLinks } from './legal.js';

const logo = () => h('img', { class: 'logo', src: '/icon.svg', alt: '' });

/** Переключатель языка на экранах входа: выбор запоминается в браузере, после входа главным становится язык аккаунта. */
export function langSelect(onChange) {
  const sel = h('select', { class: 'langsel', 'aria-label': t('Язык'), onchange: () => { setLang(sel.value); (onChange || (() => document.dispatchEvent(new Event('gvm-relang'))))(sel.value); } },
    LANGUAGES.map((l) => h('option', { value: l.code, selected: l.code === getLang(), text: `${l.flag ? l.flag + ' ' : ''}${l.name}` })));
  return sel;
}
function shell(title, sub, ...content) {
  return h('main', { class: 'auth' }, h('div', { class: 'auth-card' }, h('div', { class: 'auth-lang' }, langSelect()), logo(), h('h1', { text: title }), sub ? h('p', { class: 'hint', text: sub }) : null, ...content, legalLinks()));
}
/** Решение proof-of-work задачи CAPTCHA: ищем nonce, при котором SHA-256(challenge + nonce) начинается с bits нулевых бит. */
export async function solvePow({ challenge, bits }) {
  const enc = new TextEncoder();
  const ok = (h) => { let need = bits; for (let i = 0; i < h.length && need > 0; i++, need -= 8) { const m = need >= 8 ? 0xff : (0xff << (8 - need)) & 0xff; if (h[i] & m) return false; } return true; };
  for (let base = 0; ; base += 256) {
    const hs = await Promise.all(Array.from({ length: 256 }, (_, i) => crypto.subtle.digest('SHA-256', enc.encode(challenge + (base + i))).then((b) => new Uint8Array(b))));
    const i = hs.findIndex(ok);
    if (i >= 0) return String(base + i);
  }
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

function phoneFields(){
  const phone=h('input',{name:'phone',type:'tel',autocomplete:'tel',placeholder:'+380…'});
  const sms=h('input',{name:'sms',inputmode:'numeric',maxlength:10,autocomplete:'one-time-code'});
  const send=h('button',{class:'btn sec block',type:'button',text:t('Отправить SMS')});
  const box=h('div',null,field(t('Телефон'),phone),send,field(t('Код из SMS'),sms));
  const token=formToken();
  send.onclick=async()=>{
    send.disabled=true;
    try{
      const form=box.closest('form');
      await A.post('/auth/phone-code',{phone:phone.value,ft:await token,turnstile:turnstileToken(form)});
      toast(t('Код отправлен'));
      sms.focus();
    }catch(e){toast(e.message,{error:true});}
    finally {send.disabled=false;window.turnstile?.reset();}
  };
  return box;
}

export function renderLogin(root, { onAuth, go, notice }) {
  let pow = null; // решённая CAPTCHA
  const totpRow = h('div', { class: 'hidden' }, field(t('Код из приложения-аутентификатора'), h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 20 })), h('div', { class: 'hint', text: t('Можно ввести резервный код.') }));
  const powBox = h('div', { class: 'notice hidden' });
  const form = h('form', { novalidate: true, autocomplete: 'on' },
    notice ? h('div', { class: 'notice' }, notice) : null,
    field(t('Email или имя пользователя'), h('input', { name: 'login', autocomplete: 'username', required: true, autofocus: true })),
    field(t('Пароль'), h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
    totpRow, powBox,
    h('input', { class: 'hp', name: 'homepage_url', tabindex: -1, autocomplete: 'off', 'aria-hidden': 'true' }),
    turnstileBox(),
    h('div', { class: 'err formerr', role: 'alert' }),
    h('button', { class: 'btn block', type: 'submit', text: t('Войти') }),
    h('div', { class: 'links' }, h('a', { href: '/forgot', onclick: (e) => { e.preventDefault(); go('/forgot'); } }, t('Забыли пароль?')), h('a', { href: '/register', onclick: (e) => { e.preventDefault(); go('/register'); } }, t('Создать аккаунт'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const d = Object.fromEntries(new FormData(form));
      const r = await A.post('/auth/login', { login: d.login, password: d.password, phone:d.phone, sms:d.sms, homepage_url: d.homepage_url, turnstile: turnstileToken(form), code: d.code || undefined, powChallenge: pow?.challenge, powNonce: pow?.nonce });
      await onAuth(r.user);
    } catch (err) {
      if (err.code === 'totp_required') {
        totpRow.classList.remove('hidden');
        const c = form.querySelector('[name="code"]'); c.focus();
        if (c.value) form.querySelector('.formerr').textContent = err.message; else form.querySelector('.formerr').textContent = '';
        if (!c.value) toast(err.message);
      } else if (err.code === 'captcha_required' && err.data.pow) {
        form.querySelector('.formerr').textContent = '';
        powBox.classList.remove('hidden'); powBox.textContent = t('Слишком много неудачных попыток. Выполняется проверка, что вы не робот…');
        try { pow = { challenge: err.data.pow.challenge, nonce: await solvePow(err.data.pow) }; powBox.classList.add('hidden'); btn.disabled = false; form.requestSubmit(); return; }
        catch { powBox.textContent = t('Не удалось выполнить проверку. Повторите попытку.'); }
      } else if(err.code==='phone_required'){
        if(!form.querySelector('[name=phone]')) totpRow.before(phoneFields());
        form.querySelector('[name=phone]').focus();
      } else if (err.code === 'banned') {
        form.reset();
        renderBanned(root, {ban:err.data.ban,go});
      } else if (err.code === 'email_not_verified') form.querySelector('.formerr').append(err.message, ' ', h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); resend(form.login.value); } }, t('Отправить письмо ещё раз')));
      else showErrors(form, err);
    } finally { btn.disabled = false; if(form.isConnected) window.turnstile?.reset(); }
  });
  async function resend(login) {
    try { await A.post('/auth/resend-verification', { email: login, ft: await formToken() }); toast(t('Если такой аккаунт есть, мы отправили письмо.')); } catch (e) { toast(e.message, { error: true }); }
  }
  clear(root).append(shell(t('Вход'), t('Сообщения защищены сквозным шифрованием'), form));
}

export async function renderRegister(root, { onAuth, go }, init = {}) {
  const ft = await formToken();
  const regLang = langSelect(() => { const d = Object.fromEntries(new FormData(form)); delete d.password; renderRegister(root, { onAuth, go }, d); });
  const form = h('form', { novalidate: true, autocomplete: 'on' },
    S.config.registrationEnabled ? null : h('div', { class: 'notice bad' }, t('Регистрация временно закрыта администратором.')),
    h('label', { class: 'field' }, h('span', { text: t('Язык') }), regLang),
    field(t('Имя пользователя'), h('input', { name: 'username', autocomplete: 'username', required: true, maxlength: 24, placeholder: 'alice_01', value: init.username || '' })),
    field(t('Отображаемое имя'), h('input', { name: 'displayName', autocomplete: 'name', maxlength: 40, value: init.displayName || '' })),
    field('Email', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, value: init.email || '' })),
    S.config.phoneRequired?phoneFields():null,
    field(t('Пароль (не короче 10 символов)'), h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: 10 })),
    h('input', { class: 'hp', name: 'homepage_url', tabindex: -1, autocomplete: 'off', 'aria-hidden': 'true' }),
    turnstileBox(),
    h('label', { class: 'check terms-accept' }, h('input', { type: 'checkbox', name: 'acceptTerms' }), h('span', {}, ...acceptLabel())),
    h('div', { class: 'notice' }, icon('lock', 'ico'), ' ', t('Ключи шифрования создаются на вашем устройстве. Если вы потеряете все устройства и не сделаете резервную копию, старые сообщения восстановить нельзя.')),
    h('div', { class: 'err formerr', role: 'alert' }),
    h('button', { class: 'btn block', type: 'submit', text: t('Зарегистрироваться') }),
    h('div', { class: 'links' }, h('a', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, t('У меня уже есть аккаунт'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const d = Object.fromEntries(new FormData(form));
      if (!form.querySelector('[name=acceptTerms]').checked) { form.querySelector('.formerr').textContent = acceptError(); return; }
      delete d.acceptTerms;
      const r = await A.post('/auth/register', { ...d, lang: getLang(), ft, turnstile: turnstileToken(form) });
      if (r.needsVerification) {
        clear(root).append(shell(t('Проверьте почту'), null, h('p', { text: t('Мы отправили письмо со ссылкой для подтверждения адреса. Перейдите по ссылке, затем войдите.') }), h('button', { class: 'btn block', onclick: () => go('/') }, t('Ко входу'))));
      } else await onAuth(r.user, { fresh: true });
    } catch (err) { showErrors(form, err); } finally { btn.disabled = false; }
  });
  clear(root).append(shell(t('Регистрация'), null, form));
}

export async function renderForgot(root, { go }) {
  const form = h('form', { novalidate: true },
    h('div', { class: 'notice warn' }, t('Пока что у нас нет возможности рассылки писем, поэтому ссылка на почту не отправляется.')),
    h('p', { class: 'hint', text: t('Пароль можно восстановить по ключу восстановления (его создают в настройках, пока вы вошли в аккаунт). Нет ключа — напишите в поддержку с другого аккаунта или попросите администрацию выдать ссылку сброса.') }),
    field(t('Имя пользователя'), h('input', { name: 'username', autocomplete: 'username', required: true })),
    field(t('Ключ восстановления'), h('input', { name: 'key', autocomplete: 'off', placeholder: 'GV-XXXX-XXXX-XXXX-XXXX', required: true })),
    field(t('Новый пароль'), h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: 10 })),
    h('div', { class: 'err formerr' }), h('button', { class: 'btn block', type: 'submit', text: t('Сменить пароль') }),
    h('div', { class: 'links' }, h('a', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, t('Назад ко входу'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const d = Object.fromEntries(new FormData(form));
      await A.post('/auth/recover', { username: d.username.trim().replace(/^@/, ''), key: d.key, password: d.password });
      toast(t('Пароль изменён. Войдите с новым паролем.')); go('/');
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

const fmtDt = (iso) => (iso ? new Date(iso).toLocaleString(getLocale()) : '');
export function renderBanned(root,{ban,go}){
  const prior=ban.appeal;
  const active=prior && ['new','reviewing'].includes(prior.status);
  const text=h('textarea',{name:'text',rows:4,maxlength:1000,placeholder:active?t('Приложите дополнительные сведения'):
    t('Почему блокировка ошибочна? Опишите ситуацию (не короче 10 символов).')});
  const err=h('div',{class:'err',role:'alert'});
  const ok=h('div',{class:'ok',role:'status'});
  const send=h('button',{class:'btn block',type:'button',text:active?t('Дополнить обращение'):t('Отправить обращение'),
    onclick:async()=>{
      err.textContent='';send.disabled=true;
      try{
        const r=await A.post('/auth/appeal',{ticket:ban.ticket,text:text.value,evidence:!!active,reportId:prior?.id});
        ok.textContent=t('Материалы приняты. Для проверки статуса повторите вход.')+' №'+r.id;
        send.remove();text.remove();
      }catch(e){err.textContent=e.message;send.disabled=false;}
    }});
  clear(root).append(shell(ban.linked?t('Доступ ограничен'):t('Аккаунт заблокирован'),null,
    h('div',{class:'notice bad'},t('Причина: {reason}',{reason:ban.linked?tr(ban.reason):ban.reason}),h('br'),
      ban.expiresAt?t('Действует до: {date}',{date:fmtDt(ban.expiresAt)}):t('Блокировка бессрочная.')),
    prior?h('section',{class:'stack'},h('b',{text:'№'+prior.id+' · '+reportStatus(prior.status)}),
      h('small',{text:fmtDt(prior.updatedAt)}),
      prior.events.map(e=>h('div',{class:'notice',text:(e.kind==='evidence'?t('Вы'):t('Модератор'))+' · '+fmtDt(e.created_at)+' — '+e.note})),
      prior.note?h('div',{class:'notice',text:prior.note}):null):null,
    h('p',{class:'hint',text:t('Опишите ситуацию. Не отправляйте пароли, ключи и коды подтверждения.')}),
    text,err,ok,send,h('button',{class:'btn ghost block',type:'button',onclick:()=>go('/')},t('Назад ко входу'))));
}
