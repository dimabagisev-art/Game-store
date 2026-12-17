// Окна: профиль, группа, новый чат/группа, контакты, пересылка, проверка ключей, жалоба.
import { h, clear, icon, avatar, modal, toast, confirmBox, debounce, fmtLastSeen, fileToBytes } from './ui.js';
import { scamBanner } from './chatfeatures.js';
import { t } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { prepareAvatar } from './image.js';
import { profileGifts, openCatalog } from './gifts.js';
import { profileNft } from './gvam.js';
import { coverHeader, nameWithBadge, verifyNote } from './nftart.js';

const personRow = (u, right, onclick) =>
  h('div', { class: 'item', style: 'padding:8px 0', role: onclick ? 'button' : undefined, tabindex: onclick ? 0 : undefined, onclick },
    avatar(u, { size: 'sm', online: u.online }),
    h('div', { class: 'main' }, h('div', { class: 'name', text: u.displayName }), h('div', { class: 'sub', text: '@' + u.username })), right);

function userPicker({ exclude = new Set(), multi = true, onChange }) {
  const selected = new Map();
  const results = h('div');
  const chips = h('div', { class: 'row', style: 'flex-wrap:wrap;margin-bottom:8px' });
  const inp = h('input', { type: 'search', class: 'input', placeholder: t('Имя пользователя или контакт'), 'aria-label': t('Поиск людей'), autocomplete: 'off' });
  let contacts = [];
  const drawChips = () => { clear(chips); for (const u of selected.values()) chips.append(h('button', { type: 'button', class: 'btn small sec', onclick: () => { selected.delete(u.id); drawChips(); draw(); onChange?.(selected); } }, u.displayName + ' ✕')); };
  let shown = [];
  function draw() {
    clear(results);
    for (const u of shown) {
      if (exclude.has(u.id) || u.id === S.me.id) continue;
      results.append(personRow(u, h('input', { type: 'checkbox', checked: selected.has(u.id), 'aria-label': u.displayName, tabindex: -1 }), () => {
        if (!multi) { selected.clear(); selected.set(u.id, u); onChange?.(selected); return; }
        selected.has(u.id) ? selected.delete(u.id) : selected.set(u.id, u); drawChips(); draw(); onChange?.(selected);
      }));
    }
    if (!results.firstChild) results.append(h('div', { class: 'empty', text: inp.value.trim().length >= 2 ? t('Ничего не найдено') : t('Введите минимум 2 символа имени пользователя') }));
  }
  const search = debounce(async () => {
    const q = inp.value.trim().replace(/^@/, '');
    if (q.length < 2) { shown = contacts; draw(); return; }
    try { shown = (await A.get(`/users/search?q=${encodeURIComponent(q)}`)).items; } catch { shown = []; }
    draw();
  }, 250);
  inp.addEventListener('input', search);
  A.get('/contacts').then((r) => { contacts = r.items; if (inp.value.trim().length < 2) { shown = contacts; draw(); } }).catch(() => {});
  draw();
  return { el: h('div', null, inp, chips, h('div', { style: 'max-height:42vh;overflow:auto' }, results)), selected };
}

export function openNewMenu(mode) {
  if (mode === 'group') return openNewGroup();
  if (mode === 'contacts') return openContacts();
  const m = modal({ title: t('Новый чат'), body: h('div', { class: 'stack' }) });
  const picker = userPicker({ multi: false, onChange: (sel) => { const u = [...sel.values()][0]; if (u) { m.close(); window.gvmStartDm(u.id); } } });
  m.body.append(h('div', { class: 'row' }, h('button', { class: 'btn sec grow', onclick: () => { m.close(); openNewGroup(); } }, icon('users'), ' ', t('Новая группа')), h('button', { class: 'btn sec grow', onclick: () => { m.close(); openContacts(); } }, icon('user'), ' ', t('Контакты'))), picker.el);
}
function openNewGroup() {
  const title = h('input', { class: 'input', maxlength: 60, placeholder: t('Название группы'), 'aria-label': t('Название группы') });
  const err = h('div', { class: 'err error' });
  const picker = userPicker({});
  modal({ title: t('Новая группа'), body: h('div', { class: 'stack' }, title, picker.el, err, h('p', { class: 'hint', text: t('Сообщения в группе шифруются отдельно для каждого участника. Новые участники не видят историю до вступления.') })), actions: [
    { label: t('Создать'), onClick: async () => {
      try {
        const { conversation } = await A.post('/conversations/group', { title: title.value, memberIds: [...picker.selected.keys()] });
        C.upsertConv(conversation); await C.refreshConv(conversation.id); window.gvmSelect(conversation.id);
      } catch (e) { err.textContent = e.message; return false; }
    } }] });
}
function openContacts() {
  const body = h('div', { class: 'stack' });
  const list = h('div');
  const m = modal({ title: t('Контакты'), body });
  async function load() {
    const { items } = await A.get('/contacts');
    clear(list);
    if (!items.length) list.append(h('div', { class: 'empty', text: t('Контактов пока нет. Добавьте человека из его профиля или через поиск ниже.') }));
    for (const u of items) list.append(personRow(u, h('button', { class: 'icon-btn', title: t('Удалить из контактов'), 'aria-label': t('Удалить из контактов'), onclick: async (e) => { e.stopPropagation(); await A.del(`/contacts/${u.id}`); load(); } }, icon('x')), () => { m.close(); window.gvmStartDm(u.id); }));
  }
  const picker = userPicker({ multi: false, onChange: async (sel) => { const u = [...sel.values()][0]; if (u) { try { await A.post('/contacts', { userId: u.id }); toast(t('Добавлено в контакты')); load(); } catch (e) { toast(e.message, { error: true }); } } } });
  body.append(list, h('h3', { class: 'hint', text: t('Добавить контакт') }), picker.el);
  load();
}

export async function openProfile(userId, conv) {
  const u = await C.getUser(userId, { fresh: true });
  const tr = await S.messenger.trustOf(userId).catch(() => null);
  const body = h('div', { class: 'stack', style: 'text-align:center' },
    coverHeader(u.cover?.profile, [
      h('div', { style: 'display:flex;justify-content:center' }, avatar(u, { size: 'lg', online: u.online })),
      h('div', null, h('div', { style: 'font-size:1.3em;font-weight:700' }, nameWithBadge(u, { px: 20 })), h('div', { class: 'hint', text: '@' + u.username })),
      h('div', { class: u.online ? 'ok' : 'hint', text: u.online ? t('в сети') : u.lastSeen ? fmtLastSeen(u.lastSeen) : '' })]),
    u.verified ? verifyNote(u.verified) : null,
    u.statusText || u.statusEmoji ? h('div', { text: `${u.statusEmoji || ''} ${u.statusText || ''}`.trim() }) : null,
    scamBanner(u),
    u.bio ? h('p', { class: 'hint', style: 'white-space:pre-wrap', text: u.bio }) : null,
    u.deleted ? null : profileGifts(u.id, { self: u.self }),
    u.deleted ? null : profileNft(u.id, { self: u.self }),
    tr && tr.state !== 'self' ? h('div', { class: tr.state === 'changed' ? 'notice bad' : 'notice', style: 'text-align:left' }, icon('shield'), ' ', tr.state === 'changed' ? t('Ключ шифрования изменился — нужна проверка.') : tr.verified ? t('Ключ проверен.') : t('Ключ принят при первом контакте, но не сверен.')) : null);
  const m = modal({ title: t('Профиль'), body, actions: [] });
  const btns = h('div', { class: 'row', style: 'flex-wrap:wrap;justify-content:center' });
  const add = (label, fn, kind = 'sec') => btns.append(h('button', { class: `btn small ${kind}`, onclick: async () => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } } }, label));
  if (!u.self && !u.deleted) {
    add(u.isContact ? t('Убрать из контактов') : t('В контакты'), async () => { u.isContact ? await A.del(`/contacts/${u.id}`) : await A.post('/contacts', { userId: u.id }); m.close(); openProfile(userId, conv); });
    add(t('Подарить подарок'), () => { m.close(); openCatalog({ toUserId: u.id }); });
    add(t('Номер безопасности'), () => { m.close(); openTrust(userId); });
    add(u.isBlocked ? t('Разблокировать') : t('Заблокировать'), async () => {
      if (!u.isBlocked && !(await confirmBox(t('Заблокировать?'), t('Пользователь не сможет вам писать. Вы можете разблокировать его в настройках.'), { danger: true, ok: t('Заблокировать') }))) return;
      u.isBlocked ? await A.del(`/blocks/${u.id}`) : await A.post('/blocks', { userId: u.id });
      S.users.delete(u.id); if (conv) await C.refreshConv(conv.id); emit('conv-changed', conv?.id); m.close();
    }, 'sec');
    add(t('Пожаловаться'), () => { m.close(); openReport(u.id, conv?.id, ''); }, 'danger');
  }
  body.append(btns);
}

export async function openTrust(userId, { onAccept } = {}) {
  const u = await C.getUser(userId);
  let number, tr;
  try { [number, tr] = await Promise.all([S.messenger.safety(userId), S.messenger.trustOf(userId)]); } catch (e) { toast(e.message, { error: true }); return; }
  const m = modal({ title: t('Проверка шифрования'), body: h('div', { class: 'stack' },
    h('p', { text: t('Сравните этот номер с номером у {name} — лично, по звонку или в другом мессенджере. Если номера совпадают, переписка защищена от подмены ключей сервером.', { name: u.displayName }) }),
    h('div', { class: 'safety mono', text: number }),
    tr.state === 'changed' ? h('div', { class: 'notice bad', text: t('Ключ собеседника изменился с момента, когда вы его принимали.') }) : null), actions: [
    { label: t('Номера совпадают'), onClick: async () => { await S.messenger.acceptKey(userId, { verified: true }); S.trust.delete(userId); toast(t('Ключ отмечен как проверенный')); onAccept?.(); } },
    ...(tr.state !== 'trusted' ? [{ label: t('Принять без проверки'), kind: 'sec', onClick: async () => { await S.messenger.acceptKey(userId, { verified: false }); S.trust.delete(userId); onAccept?.(); } }] : []),
  ] });
  return m;
}

export function openReport(userId, convId, excerpt, preset = '') {
  const cats = [['user', t('Жалоба на пользователя')], ['spam', t('Спам')], ['abuse', t('Оскорбления или угрозы')], ['fraud', t('Мошенничество')], ...(convId && S.convs.get(convId)?.kind === 'group' ? [['group', t('Нарушение правил группы')]] : [])];
  const category = h('select', { name: 'category' }, cats.map(([v, l]) => h('option', { value: v, text: l, selected: v === (preset || 'user') })));
  const details = h('textarea', { rows: 3, maxlength: 1000, placeholder: t('Что произошло?') });
  const attach = h('input', { type: 'checkbox' });
  modal({ title: t('Пожаловаться'), body: h('div', { class: 'stack' },
    h('div', { class: 'notice' }, icon('lock', 'ico'), ' ', t('Переписка зашифрована, администрация её не видит. Модератор получит только то, что вы сами решите приложить.')),
    h('label', { class: 'field' }, h('span', { text: t('Категория') }), category), h('label', { class: 'field' }, h('span', { text: t('Описание') }), details),
    excerpt ? h('label', { class: 'row' }, attach, h('span', {}, t('Приложить текст этого сообщения (модератор не сможет проверить его подлинность)'))) : null,
    h('div', { class: 'hint', text: excerpt ? '«' + excerpt.slice(0, 200) + '»' : '' })), actions: [
    { label: t('Отправить'), kind: 'danger', onClick: async () => {
      try { await A.post('/reports', { userId, conversationId: convId, category: category.value, details: details.value, excerpt: attach.checked ? excerpt.slice(0, 1000) : '' }); toast(t('Жалоба отправлена')); }
      catch (e) { toast(e.message, { error: true }); return false; }
    } }] });
}

export function openForward(conv, entry) {
  const sel = new Set();
  const list = h('div', { style: 'max-height:46vh;overflow:auto' });
  for (const c of [...S.convs.values()].sort((a, b) => new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0))) {
    if (c.kind === 'dm' && (C.peerOf(c)?.deleted || C.peerOf(c)?.isBlocked)) continue;
    if (c.kind === 'group' && c.permSend === 'admins' && !(c.me.role === 'owner' || c.me.role === 'admin')) continue;
    const cb = h('input', { type: 'checkbox', tabindex: -1, 'aria-label': C.convTitle(c) });
    list.append(h('div', { class: 'item', style: 'padding:8px 0', role: 'checkbox', tabindex: 0, 'aria-checked': 'false', onclick: (e) => { sel.has(c.id) ? sel.delete(c.id) : sel.add(c.id); cb.checked = sel.has(c.id); e.currentTarget.setAttribute('aria-checked', String(cb.checked)); } },
      avatar(C.convAvatar(c), { size: 'sm' }), h('div', { class: 'main' }, h('div', { class: 'name', text: C.convTitle(c) })), cb));
  }
  modal({ title: t('Переслать'), body: list, actions: [{ label: t('Отправить'), onClick: async () => {
    const from = { name: C.userName(entry.senderId) };
    let fails = 0;
    for (const id of sel) {
      const target = S.convs.get(id);
      try {
        const p = entry.payload;
        if (p.t === 'text') await C.sendText(target, p.body, { fwd: from });
        else if (p.t === 'file') {
          // Файл принадлежит исходному чату: скачиваем, расшифровываем и загружаем заново для нового чата
          const bytes = await S.messenger.openFile(p);
          await C.sendFile(target, bytes, { name: p.name, type: p.type, w: p.w, h: p.h, dur: p.dur }, p.caption || '');
        }
      } catch { fails++; }
    }
    toast(fails ? t('Часть сообщений не отправлена') : t('Переслано'), { error: !!fails });
  } }] });
}

export async function openGroupInfo(convId) {
  const render = async () => {
    const c = await C.refreshConv(convId);
    if (!c) return;
    const iAmOwner = c.me.role === 'owner', iAmAdmin = iAmOwner || c.me.role === 'admin';
    const body = h('div', { class: 'stack' });
    const avFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr', onchange: async () => {
      const f = avFile.files[0]; if (!f) return;
      try { await A.upload(`/conversations/${convId}/avatar`, await prepareAvatar(f), 'PUT'); await C.refreshConv(convId); render(); } catch (e) { toast(e.message, { error: true }); }
    } });
    body.append(h('div', { class: 'row' }, avatar(C.convAvatar(c), { size: 'lg' }), h('div', { class: 'grow' }, h('div', { style: 'font-size:1.2em;font-weight:700', text: c.title }), h('div', { class: 'hint', text: t('Участников: {n}', { n: c.members.length }) }))));
    if (iAmAdmin) body.append(h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn small sec', onclick: async () => { const n = prompt(t('Новое название'), c.title); if (n) { try { await A.patch(`/conversations/${convId}`, { title: n }); render(); } catch (e) { toast(e.message, { error: true }); } } } }, t('Переименовать')),
      h('button', { class: 'btn small sec', onclick: () => avFile.click() }, t('Сменить фото')), avFile,
      h('label', { class: 'row hint' }, h('input', { type: 'checkbox', checked: c.permSend === 'admins', onchange: async (e) => { await A.patch(`/conversations/${convId}`, { permSend: e.target.checked ? 'admins' : 'all' }); render(); } }), t('Писать только администраторам')),
      h('label', { class: 'row hint' }, h('input', { type: 'checkbox', checked: c.permInvite === 'all', onchange: async (e) => { await A.patch(`/conversations/${convId}`, { permInvite: e.target.checked ? 'all' : 'admins' }); render(); } }), t('Приглашать могут все'))));
    const roleLabel = { owner: t('владелец'), admin: t('админ'), member: '' };
    for (const m of c.members) {
      const u = m.user || { id: m.userId, displayName: '…', username: '?' };
      const acts = h('div', { class: 'row' });
      if (iAmOwner && m.userId !== S.me.id) acts.append(h('button', { class: 'btn small sec', onclick: async () => { await A.patch(`/conversations/${convId}/members/${m.userId}`, { role: m.role === 'admin' ? 'member' : 'admin' }); render(); } }, m.role === 'admin' ? t('Снять админа') : t('Сделать админом')));
      if (iAmAdmin && m.userId !== S.me.id && m.role !== 'owner' && (iAmOwner || m.role !== 'admin')) acts.append(h('button', { class: 'icon-btn', title: t('Удалить из группы'), 'aria-label': t('Удалить из группы'), onclick: async () => { if (await confirmBox(t('Удалить участника?'), u.displayName, { danger: true, ok: t('Удалить') })) { await A.del(`/conversations/${convId}/members/${m.userId}`); render(); } } }, icon('x')));
      body.append(personRow(u, h('div', { class: 'row' }, roleLabel[m.role] ? h('span', { class: 'badge', text: roleLabel[m.role] }) : null, acts)));
    }
    if (iAmAdmin || c.permInvite === 'all') {
      const add = h('button', { class: 'btn sec block', onclick: () => {
        const picker = userPicker({ exclude: new Set(c.members.map((m) => m.userId)) });
        modal({ title: t('Добавить участников'), body: picker.el, actions: [{ label: t('Добавить'), onClick: async () => { try { await A.post(`/conversations/${convId}/members`, { userIds: [...picker.selected.keys()] }); render(); } catch (e) { toast(e.message, { error: true }); return false; } } }] });
      } }, icon('plus'), ' ', t('Добавить участников'));
      body.append(add);
    }
    body.append(h('button', { class: 'btn danger block', onclick: async () => { if (await confirmBox(t('Выйти из группы?'), t('Вы потеряете доступ к сообщениям группы.'), { danger: true, ok: t('Выйти') })) { await A.post(`/conversations/${convId}/leave`); C.dropConv(convId); m.close(); } } }, t('Выйти из группы')));
    clear(m.body).append(body);
  };
  const m = modal({ title: t('О группе'), body: h('div', { class: 'spinner' }) });
  await render();
}
