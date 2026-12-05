// Настройки: профиль, оформление, приватность, уведомления, безопасность и ключи.
import { h, clear, icon, avatar, modal, toast, confirmBox, fmtClock } from './ui.js';
import { t, setLang, getLang } from './i18n.js';
import { S, prefs, applyPrefs, emit } from './state.js';
import * as A from './api.js';
import qrcode from '../vendor/qrcode.mjs';
import { exportBackup, importBackup, transferCode } from './crypto.js';
import { prepareAvatar } from './image.js';
import { enableNotifications } from './notify.js';

function qrSvg(text) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount(), ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`); svg.setAttribute('shape-rendering', 'crispEdges'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'QR');
  const p = document.createElementNS(ns, 'path');
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  p.setAttribute('d', d); p.setAttribute('fill', '#000'); svg.append(p);
  return svg;
}

const seg = (opts, cur, onPick) => h('div', { class: 'seg', role: 'group' }, opts.map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(cur === v), onclick: (e) => { for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', 'false'); e.currentTarget.setAttribute('aria-pressed', 'true'); onPick(v); } }, l)));
const section = (title, ...kids) => h('div', { class: 'section' }, h('h3', { text: title }), ...kids);
const rowOf = (label, ctl, hint) => h('div', { class: 'setrow' }, h('div', null, h('div', { text: label }), hint ? h('div', { class: 'hint', text: hint }) : null), ctl);

export function openSettings({ onLogout, onMeChanged }) {
  const body = h('div');
  const m = modal({ title: t('Настройки'), body, wide: true });
  const save = async (fn) => { try { const r = await fn(); if (r?.user) { Object.assign(S.me, r.user); onMeChanged?.(); } } catch (e) { toast(e.message, { error: true }); } };

  async function draw() {
    clear(body);
    const me = S.me;
    // ----- профиль -----
    const name = h('input', { value: me.displayName, maxlength: 40, name: 'displayName' }), bio = h('textarea', { rows: 2, maxlength: 300 }), status = h('input', { value: me.statusText, maxlength: 80 });
    bio.value = me.bio;
    const avFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr', onchange: async () => { const f = avFile.files[0]; if (f) await save(async () => { const r = await A.upload('/me/avatar', await prepareAvatar(f), 'PUT'); toast(t('Фото обновлено')); return r; }).then(draw); } });
    body.append(section(t('Профиль'),
      h('div', { class: 'row', style: 'margin-bottom:12px' }, avatar({ ...me, id: me.id }, { size: 'lg' }), h('div', { class: 'stack' }, h('div', { class: 'hint', text: '@' + me.username + (me.email ? ' · ' + me.email : '') }), h('div', { class: 'row' }, h('button', { class: 'btn small sec', onclick: () => avFile.click() }, t('Сменить фото')), me.avatarUrl ? h('button', { class: 'btn small ghost', onclick: () => save(async () => A.del('/me/avatar')).then(draw) }, t('Удалить фото')) : null), avFile)),
      h('label', { class: 'field' }, h('span', { text: t('Имя') }), name), h('label', { class: 'field' }, h('span', { text: t('О себе') }), bio), h('label', { class: 'field' }, h('span', { text: t('Статус') }), status),
      h('button', { class: 'btn small', onclick: () => save(async () => { const r = await A.patch('/me/profile', { displayName: name.value, bio: bio.value, statusText: status.value }); toast(t('Сохранено')); return r; }) }, t('Сохранить профиль')),
      h('div', { style: 'margin-top:14px' }, h('button', { class: 'btn small sec', onclick: () => showQr() }, icon('qr'), ' ', t('Мой QR-код')))));

    // ----- оформление -----
    body.append(section(t('Оформление'),
      rowOf(t('Тема'), seg([['system', t('Авто')], ['light', t('Светлая')], ['dark', t('Тёмная')]], prefs.get('theme', 'system'), (v) => { prefs.set('theme', v); applyPrefs(); })),
      rowOf(t('Размер шрифта'), seg([['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL']], prefs.get('font', 'm'), (v) => { prefs.set('font', v); applyPrefs(); })),
      rowOf(t('Язык'), seg([['ru', 'Русский'], ['en', 'English']], getLang(), (v) => { prefs.set('lang', v); try { localStorage.setItem('gvm.lang', v); } catch { /* */ } setLang(v); location.reload(); }))));

    // ----- приватность -----
    const priv = () => ({ lastSeen: me.privacy.lastSeen, message: me.privacy.message, receipts: me.privacy.receipts });
    const setPriv = (patch) => save(async () => { const r = await A.patch('/me/privacy', { ...priv(), ...patch }); return r; });
    body.append(section(t('Приватность'),
      rowOf(t('Статус присутствия'), seg([['online', t('В сети')], ['dnd', t('Не беспокоить')], ['invisible', t('Невидимка')]], me.presenceMode, (v) => save(() => A.patch('/me/presence', { mode: v }))), t('«Невидимка»: вы не отображаетесь в сети, но получаете сообщения.')),
      rowOf(t('Кто видит «был(а) в сети»'), seg([['everyone', t('Все')], ['contacts', t('Контакты')], ['nobody', t('Никто')]], me.privacy.lastSeen, (v) => setPriv({ lastSeen: v }))),
      rowOf(t('Кто может мне писать'), seg([['everyone', t('Все')], ['contacts', t('Контакты')]], me.privacy.message, (v) => setPriv({ message: v }))),
      rowOf(t('Отчёты о прочтении'), seg([['1', t('Вкл')], ['0', t('Выкл')]], me.privacy.receipts ? '1' : '0', (v) => setPriv({ receipts: v === '1' })), t('Если выключить, вы тоже не увидите, прочитали ли ваши сообщения.')),
      rowOf(t('Чёрный список'), h('button', { class: 'btn small sec', onclick: showBlocked }, t('Открыть')))));

    // ----- уведомления -----
    body.append(section(t('Уведомления'),
      rowOf(t('Уведомления в браузере'), h('button', { class: 'btn small sec', onclick: async () => { const r = await enableNotifications(); toast(r === 'granted' ? t('Уведомления включены') : t('Уведомления не разрешены'), { error: r !== 'granted' }); } }, t('Включить')), t('Работают, пока вкладка или приложение открыты. Фоновый Web Push не реализован.')),
      rowOf(t('Показывать текст в уведомлениях'), seg([['1', t('Да')], ['0', t('Нет')]], prefs.get('notifyText', '0'), (v) => prefs.set('notifyText', v)), t('Текст расшифровывается на вашем устройстве; на экране блокировки его могут увидеть другие.')),
      rowOf(t('Звук'), seg([['1', t('Вкл')], ['0', t('Выкл')]], prefs.get('sound', '1'), (v) => prefs.set('sound', v)))));

    // ----- безопасность -----
    const keys = await S.keystore.current();
    body.append(section(t('Шифрование и ключи'),
      h('p', { class: 'hint', text: t('Ваш ключ (отпечаток): {id}', { id: keys?.keyId || '—' }) }),
      h('div', { class: 'row', style: 'flex-wrap:wrap' },
        h('button', { class: 'btn small sec', onclick: backupToServer }, t('Резервная копия на сервере')),
        h('button', { class: 'btn small sec', onclick: exportFile }, t('Скачать файл ключей')),
        h('button', { class: 'btn small sec', onclick: transfer }, t('Перенести на другое устройство'))),
      h('p', { class: 'hint', text: t('Копия шифруется парольной фразой на вашем устройстве; сервер видит только зашифрованный блок. Без копии и без устройства с ключом история недоступна.') })));
    body.append(section(t('Аккаунт'),
      h('div', { class: 'row', style: 'flex-wrap:wrap' },
        h('button', { class: 'btn small sec', onclick: changePassword }, t('Сменить пароль')),
        h('button', { class: 'btn small sec', onclick: showSessions }, t('Активные сеансы')),
        h('button', { class: 'btn small danger', onclick: deleteAccount }, t('Удалить аккаунт')))));
  }

  function showQr() {
    const url = `${location.origin}/u/${S.me.username}`;
    modal({ title: t('Мой QR-код'), body: h('div', { style: 'text-align:center' }, h('div', { class: 'qr' }, qrSvg(url)), h('p', { class: 'mono hint', text: url }), h('p', { class: 'hint', text: t('Другой человек может отсканировать код камерой телефона и открыть ваш профиль.') })) });
  }
  async function showBlocked() {
    const { items } = await A.get('/blocks');
    const list = h('div');
    const redraw = (arr) => { clear(list); if (!arr.length) list.append(h('div', { class: 'empty', text: t('Список пуст') })); for (const u of arr) list.append(h('div', { class: 'item', style: 'padding:8px 0' }, avatar(u, { size: 'sm' }), h('div', { class: 'main' }, h('div', { class: 'name', text: u.displayName }), h('div', { class: 'sub', text: '@' + u.username })), h('button', { class: 'btn small sec', onclick: async () => { await A.del(`/blocks/${u.id}`); S.users.delete(u.id); redraw(arr.filter((x) => x.id !== u.id)); } }, t('Разблокировать')))); };
    redraw(items); modal({ title: t('Чёрный список'), body: list });
  }
  function askPass(title, text, { confirm2 = false, actionLabel, run, preset }) {
    const p1 = h('input', { type: 'password', autocomplete: 'new-password', value: preset || '' }), p2 = h('input', { type: 'password', autocomplete: 'new-password' });
    const err = h('div', { class: 'err error' });
    modal({ title, body: h('div', { class: 'stack' }, h('p', { class: 'hint', text }), h('label', { class: 'field' }, h('span', { text: t('Парольная фраза (не короче 8 символов)') }), p1), confirm2 ? h('label', { class: 'field' }, h('span', { text: t('Повторите фразу') }), p2) : null, err), actions: [{ label: actionLabel, onClick: async () => {
      if (confirm2 && p1.value !== p2.value) { err.textContent = t('Фразы не совпадают'); return false; }
      try { await run(p1.value); } catch (e) { err.textContent = e.message; return false; }
    } }] });
  }
  const backupToServer = () => askPass(t('Резервная копия на сервере'), t('Придумайте парольную фразу и запомните её: восстановить её нельзя. Она не совпадает с паролем аккаунта.'), { confirm2: true, actionLabel: t('Сохранить'), run: async (pw) => { await A.put('/key-backup', { blob: await exportBackup(await S.keystore.exportRecords(), pw) }); toast(t('Копия сохранена')); } });
  const exportFile = () => askPass(t('Файл ключей'), t('Файл будет зашифрован парольной фразой. Храните его в надёжном месте.'), { confirm2: true, actionLabel: t('Скачать'), run: async (pw) => {
    const blob = new Blob([await exportBackup(await S.keystore.exportRecords(), pw)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = h('a', { href: url, download: `gvm-keys-${S.me.username}.json` }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  } });
  async function transfer() {
    const code = transferCode();
    modal({ title: t('Перенос на другое устройство'), body: h('div', { class: 'stack' },
      h('p', { text: t('1. Нажмите «Создать код» — ключи будут зашифрованы этим кодом и сохранены на сервере.') }),
      h('p', { text: t('2. На новом устройстве войдите в аккаунт и введите код в окне восстановления ключей.') }),
      h('div', { class: 'safety mono', text: code }), h('p', { class: 'hint', text: t('Код показывается один раз и нигде не хранится. Сервер видит только зашифрованную копию.') })), actions: [
      { label: t('Создать код'), stay: true, onClick: async (close) => { try { await A.put('/key-backup', { blob: await exportBackup(await S.keystore.exportRecords(), code) }); toast(t('Готово: введите код на новом устройстве')); } catch (e) { toast(e.message, { error: true }); } return false; } }] });
  }
  function changePassword() {
    const cur = h('input', { type: 'password', autocomplete: 'current-password' }), nw = h('input', { type: 'password', autocomplete: 'new-password' }), err = h('div', { class: 'err error' });
    modal({ title: t('Смена пароля'), body: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', { text: t('Текущий пароль') }), cur), h('label', { class: 'field' }, h('span', { text: t('Новый пароль (не короче 10 символов)') }), nw), err, h('p', { class: 'hint', text: t('Остальные устройства будут разлогинены. Ключи шифрования от смены пароля не зависят.') })), actions: [{ label: t('Сменить'), onClick: async () => { try { await A.post('/auth/change-password', { currentPassword: cur.value, newPassword: nw.value }); toast(t('Пароль изменён')); } catch (e) { err.textContent = e.message; return false; } } }] });
  }
  async function showSessions() {
    const list = h('div');
    const load = async () => {
      const { items } = await A.get('/auth/sessions'); clear(list);
      for (const s of items) list.append(h('div', { class: 'setrow' }, h('div', null, h('div', { text: (s.userAgent || '').slice(0, 70) || '—' }), h('div', { class: 'hint', text: `${s.ip || ''} · ${new Date(s.lastUsedAt).toLocaleString()}${s.current ? ' · ' + t('это устройство') : ''}` })), s.current ? null : h('button', { class: 'btn small sec', onclick: async () => { await A.del(`/auth/sessions/${s.id}`); load(); } }, t('Завершить'))));
    };
    await load();
    modal({ title: t('Активные сеансы'), body: list, actions: [{ label: t('Выйти на всех устройствах'), kind: 'danger', onClick: async () => { await A.post('/auth/logout-all'); onLogout(true); } }] });
  }
  async function deleteAccount() {
    const pw = h('input', { type: 'password', autocomplete: 'current-password' }), err = h('div', { class: 'err error' });
    modal({ title: t('Удаление аккаунта'), body: h('div', { class: 'stack' }, h('div', { class: 'notice bad', text: t('Аккаунт, профиль, контакты, сеансы и ваши копии сообщений будут удалены без возможности восстановления. Сообщения, уже полученные собеседниками, останутся у них.') }), h('label', { class: 'field' }, h('span', { text: t('Введите пароль для подтверждения') }), pw), err), actions: [{ label: t('Удалить навсегда'), kind: 'danger', onClick: async () => { try { await A.post('/auth/delete-account', { password: pw.value }); await S.keystore.wipe(); onLogout(true); } catch (e) { err.textContent = e.message; return false; } } }] });
  }
  draw();
  return m;
}
