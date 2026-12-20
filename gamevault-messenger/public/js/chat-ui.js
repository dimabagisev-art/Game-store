// Основной экран: список чатов, окно переписки, поле ввода.
import { h, clear, icon, iconBtn, avatar, fmtListTime, fmtClock, fmtDay, fmtLastSeen, fmtSize, fmtDuration, linkify, richText, showMenu, toast, debounce, confirmBox, modal, fileToBytes } from './ui.js';
import { t, plural } from './i18n.js';
import { S, on, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { decryptFile } from './crypto.js';
import { openProfile, openGroupInfo, openForward, openTrust, openNewMenu, openReport } from './panels.js';
import { openNews, openNotices, restrictionBanner, loadCounters } from './notices.js';
import { isStaff } from './labels.js';
import { loadTimeline, itemsFor, renderCall, renderGift } from './timeline.js';
import { openCatalog, openCollection } from './gifts.js';
import { openWallet } from './wallet.js';
import { openWalletHub } from './gvam.js';
import { openSupport, openUsernames, openVerificationBot } from './social.js';
import { vbadge } from './nftart.js';
import { piece } from './board.js';
import { openGames } from './games.js';
import { applyTheme, openThemePicker, openTtl, ttlLabel, openSchedule, openRemind, openFolderManager, loadFolders, openPollCreate, pollCard, scamNote, scamBanner } from './chatfeatures.js';

const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const blobUrls = new Map();

export function renderMain(root, { onSettings, onAdmin, onLogout, startCall }) {
  let tab = S.tab;
  let query = '';
  let found = [], bots = [];
  const listEl = h('div', { class: 'list', role: 'list' });
  const chatEl = h('section', { class: 'chat', 'aria-label': t('Чат') });
  const app = h('div', { class: 'app', 'data-pane': S.activeId ? 'chat' : 'list' });
  const searchIn = h('input', { type: 'search', placeholder: t('Поиск'), 'aria-label': t('Поиск чатов и людей'), autocomplete: 'off' });
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const gamesBtn = h('button', { class: 'games-tab', 'aria-haspopup': 'dialog', onclick: openGames }, icon('games'), t('Игры'));

  const chessBtn = h('button',{class:'chess-tab','aria-haspopup':'dialog',onclick:()=>openGames('chess')},piece('N'),t('Шахматы'));

  // ----- меню -----
  const menuBtn = iconBtn('menu', t('Меню'), (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, [
      { label: t('Новая группа'), icon: 'users', onClick: () => openNewMenu('group') },
      { label: t('Контакты'), icon: 'user', onClick: () => openNewMenu('contacts') },
      { label: t('Избранное'), icon: 'bookmark', onClick: openSaved },
      'hr',
      { label: t('Кошелёк'), icon: 'wallet', onClick: () => openWalletHub() },
      { label: t('NFT и рынок'), icon: 'gift', onClick: () => openWalletHub('market') },
      { label: t('Юзернеймы'), icon: 'user', onClick: openUsernames },
      { label: t('Поддержка'), icon: 'bell', onClick: openSupport },
      { label: t('Подарки'), icon: 'gift', onClick: () => openCatalog() },
      { label: t('Настройки'), icon: 'gear', onClick: onSettings },
      { label: t('Папки чатов'), icon: 'folder', onClick: openFolderManager },
      { label: 'GameVault News', icon: 'megaphone', onClick: () => openNews() },
      { label: t('Уведомления'), icon: 'bell', onClick: () => openNotices() },
      ...(isStaff(S.me) ? [{ label: t('Админ-панель'), icon: 'shield', onClick: onAdmin }] : []),
      'hr',
      { label: t('Выйти'), icon: 'x', onClick: onLogout },
    ]);
  });
  async function openSaved() {
    const { conversation } = await A.post('/conversations/saved');
    C.upsertConv(conversation); await C.refreshConv(conversation.id); select(conversation.id);
  }

  const bellBadge = h('span', { class: 'badge bellbadge', hidden: true });
  const bell = iconBtn('bell', t('Уведомления'), () => openNotices());
  bell.classList.add('relative'); bell.append(bellBadge);
  const head = h('div', { class: 'sb-head' }, menuBtn, h('div', { class: 'search' }, icon('search', ''), searchIn), bell, iconBtn('plus', t('Новый чат'), () => openNewMenu('chat')));
  const restr = restrictionBanner();
  app.append(h('aside', { class: 'sidebar' }, head, restr.el, tabsEl, listEl), chatEl);
  const drawBell = () => { const n = S.unreadNotices || 0; bellBadge.hidden = !n; bellBadge.textContent = n > 99 ? '99+' : n; };
  root.append(app);

  function drawTabs() {
    const unreadOf = (f) => [...S.convs.values()].filter((c) => !c.me.archived && f(c)).reduce((n, c) => n + (c.me.muted ? 0 : c.unread || 0), 0);
    const fold = (S.folders || []).map((f) => [`f:${f.id}`, f.name, unreadOf((c) => f.chatIds.includes(c.id))]);
    if (tab.startsWith('f:') && !fold.some(([k]) => k === tab)) tab = S.tab = 'all';
    const defs = [['all', t('Все'), unreadOf(() => true)], ['dm', t('Личные'), unreadOf((c) => c.kind === 'dm')], ['group', t('Группы'), unreadOf((c) => c.kind === 'group')], ...fold, ['archive', t('Архив'), 0]];
    clear(tabsEl).append(...defs.map(([k, label, n]) => h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = S.tab = k; drawTabs(); drawList(); } }, label, n ? ' ' : null, n ? h('span', { class: 'badge', text: n > 99 ? '99+' : n }) : null)));
    tabsEl.firstChild.after(gamesBtn,chessBtn);
  }

  function lastLine(c) {
    if (S.typing.get(c.id)?.size) return h('span', { class: 'status on', text: t('печатает…') });
    const mine = c.last?.senderId === S.me.id && c.kind !== 'saved';
    return [mine ? t('Вы: ') : (c.kind === 'group' && c.last ? `${C.userName(c.last.senderId)}: ` : ''), c.lastPreview || (c.last ? '' : t('Нет сообщений'))].join('');
  }
  function convItem(c) {
    const peer = C.peerOf(c);
    return h('button', { class: 'item', role: 'listitem', 'aria-current': String(c.id === S.activeId), onclick: () => select(c.id), oncontextmenu: (e) => { e.preventDefault(); convMenu(e.clientX, e.clientY, c); } },
      c.kind === 'saved' ? h('div', { class: 'av' }, icon('bookmark')) : avatar(C.convAvatar(c), { online: !!peer?.online, dnd: !!peer?.dnd }),
      h('div', { class: 'main' },
        h('div', { class: 'top' }, h('span', { class: 'name' }, C.convTitle(c), peer?.verified ? h('span', { class: 'vb-wrap' }, vbadge(peer.verified, 14)) : null), h('span', { class: 'time', text: fmtListTime(c.lastMessageAt) })),
        h('div', { class: 'bot' }, h('span', { class: 'sub' }, lastLine(c)), c.unread ? h('span', { class: `badge ${c.me.muted ? 'muted' : ''}`, text: c.unread > 99 ? '99+' : c.unread }) : null)));
  }
  /** Официальный канал «GameVault News» — закреплён вверху списка. */
  function newsItem() {
    const n = S.unreadNews || 0;
    return h('button', { class: 'item newsitem', role: 'listitem', onclick: () => openNews() },
      h('div', { class: 'av official' }, icon('megaphone')),
      h('div', { class: 'main' }, h('div', { class: 'top' }, h('span', { class: 'name' }, 'GameVault News ', h('span', { class: 'verified', title: t('Официальный канал') }, '✓'))),
        h('div', { class: 'bot' }, h('span', { class: 'sub', text: t('Новости и объявления администрации') }), n ? h('span', { class: 'badge', text: n > 99 ? '99+' : n }) : null)));
  }
  function convMenu(x, y, c) {
    showMenu(x, y, [
      { label: c.me.archived ? t('Вернуть из архива') : t('В архив'), icon: 'archive', onClick: async () => { await A.patch(`/conversations/${c.id}/me`, { archived: !c.me.archived }); await C.refreshConv(c.id); } },
      { label: c.me.muted ? t('Включить уведомления') : t('Отключить уведомления'), icon: c.me.muted ? 'bell' : 'bellOff', onClick: async () => { await A.patch(`/conversations/${c.id}/me`, { muted: !c.me.muted }); await C.refreshConv(c.id); } },
    ]);
  }
  function drawList() {
    clear(listEl);
    const q = query.trim().toLowerCase();
    const folder = tab.startsWith('f:') ? (S.folders || []).find((f) => `f:${f.id}` === tab) : null;
    let items = [...S.convs.values()].filter((c) => (tab === 'archive' ? c.me.archived : !c.me.archived && (folder ? folder.chatIds.includes(c.id) : tab === 'all' || c.kind === tab || (tab === 'dm' && c.kind === 'saved'))));
    if (q) items = [...S.convs.values()].filter((c) => C.convTitle(c).toLowerCase().includes(q) || C.peerOf(c)?.username?.toLowerCase().includes(q));
    items.sort((a, b) => new Date(b.lastMessageAt || b.createdAt) - new Date(a.lastMessageAt || a.createdAt));
    if (!q && tab === 'all') listEl.append(newsItem());
    for (const c of items) listEl.append(convItem(c));
    if (bots.length) {
      listEl.append(h('div', { class: 'hint', style: 'padding:10px 14px', text: t('Боты') }));
      for (const b of bots) listEl.append(h('button', { class: 'item', role: 'listitem', onclick: () => { openVerificationBot(); } }, h('div', { class: 'av' }, vbadge('team', 28)), h('div', { class: 'main' }, h('div', { class: 'name', text: b.title }), h('div', { class: 'sub', text: b.name + ' · ' + t('бот') }))));
    }
    if (q && found.length) {
      listEl.append(h('div', { class: 'hint', style: 'padding:10px 14px', text: t('Люди') }));
      for (const u of found) listEl.append(h('button', { class: 'item', role: 'listitem', onclick: () => startDm(u.id) }, avatar(u, { online: u.online }), h('div', { class: 'main' }, h('div', { class: 'name' }, u.displayName, u.verified ? h('span', { class: 'vb-wrap' }, vbadge(u.verified, 14)) : null), h('div', { class: 'sub', text: '@' + u.username }))));
    }
    if (!listEl.firstChild) listEl.append(h('div', { class: 'empty' }, q ? t('Ничего не найдено') : tab === 'archive' ? t('Архив пуст') : t('Чатов пока нет. Найдите человека по имени пользователя через поиск или кнопку «+».')));
  }
  const runSearch = debounce(async () => {
    const q = query.trim().replace(/^@/, '');
    found = []; bots = [];
    if (/^@verification$/i.test(query.trim())) { try { bots = (await A.get('/bots/search?q=' + encodeURIComponent(query.trim()))).items; } catch { /* лимит */ } }
    if (q.length >= 2) { try { found = (await A.get(`/users/search?q=${encodeURIComponent(q)}`)).items; } catch { /* лимит запросов */ } }
    drawList();
  }, 250);
  searchIn.addEventListener('input', () => { query = searchIn.value; drawList(); runSearch(); });

  async function startDm(userId) {
    try {
      const { conversation } = await A.post('/conversations/dm', { userId });
      C.upsertConv(conversation);
      await C.refreshConv(conversation.id);
      searchIn.value = ''; query = ''; found = [];
      select(conversation.id);
    } catch (e) { toast(e.message, { error: true }); }
  }
  async function select(id) {
    S.activeId = id;
    app.dataset.pane = 'chat';
    if (location.hash !== `#/c/${id}`) history.replaceState(null, '', `#/c/${id}`);
    emit('active');
    drawList();
    await showChat(id);
  }
  window.gvmStartDm = startDm;
  window.gvmSelect = select;

  // ================= Окно чата =================
  let cleanup = [];
  let view = null; // { id, msgsEl, ... }
  const drafts = new Map();
  const lastTyped = new Map();
  const ctxState = { reply: null, edit: null };

  async function showChat(id) {
    cleanup.forEach((f) => f()); cleanup = [];
    clear(chatEl);
    const conv = S.convs.get(id);
    if (!conv) { chatEl.append(placeholder()); return; }
    ctxState.reply = null; ctxState.edit = null;

    const titleEl = h('div', { class: 'title', text: C.convTitle(conv) });
    const statusEl = h('div', { class: 'status' });
    const peer = () => C.peerOf(S.convs.get(id));
    const who = h('div', { class: 'who', role: 'button', tabindex: 0, onclick: openInfo, onkeydown: (e) => e.key === 'Enter' && openInfo() }, titleEl, statusEl);
    function openInfo() { const c = S.convs.get(id); if (c.kind === 'dm') openProfile(peer().id, c); else if (c.kind === 'group') openGroupInfo(id); }
    const avSlot = h('div');
    const calls = conv.kind === 'dm' ? [iconBtn('phone', t('Аудиозвонок'), () => startCall(id, false)), iconBtn('video', t('Видеозвонок'), () => startCall(id, true)), iconBtn('gift', t('Подарок'), () => openCatalog({ toUserId: peer()?.id }))] : [];
    const searchBar = h('div', { class: 'pinbar', hidden: true });
    const head = h('div', { class: 'chat-head' }, iconBtn('back', t('Назад'), () => { app.dataset.pane = 'list'; S.activeId = null; history.replaceState(null, '', location.pathname); emit('active'); drawList(); showChat(null); }, 'back'), avSlot, who, ...calls,
      iconBtn('search', t('Поиск по чату'), () => toggleSearch()), iconBtn('lock', t('Шифрование: что видит сервер'), () => import('./transparency.js').then((x) => x.openTransparency(id)), 'enc-btn'), iconBtn('more', t('Ещё'), (e) => { const r = e.currentTarget.getBoundingClientRect(); chatMenu(r.left - 120, r.bottom + 4); }));
    const pinEl = h('div', { class: 'pinbar', hidden: true });
    const msgsEl = h('div', { class: 'msgs', role: 'log', 'aria-live': 'polite', 'aria-label': t('Сообщения') });
    const typingEl = h('div', { class: 'typing', 'aria-live': 'polite' });
    const jump = h('button', { class: 'icon-btn jump', type: 'button', hidden: true, title: t('Вниз'), 'aria-label': t('Вниз'), onclick: () => { msgsEl.scrollTop = msgsEl.scrollHeight; } }, icon('down'));
    const banner = h('div');
    const composerEl = h('div', { class: 'composer' });
    chatEl.append(head, banner, searchBar, pinEl, msgsEl, jump, typingEl, composerEl);
    view = { id, msgsEl };

    function drawHead() {
      const c = S.convs.get(id); if (!c) return;
      titleEl.textContent = C.convTitle(c);
      const p = C.peerOf(c);
      clear(avSlot).append(c.kind === 'saved' ? h('div', { class: 'av sm' }, icon('bookmark')) : avatar(C.convAvatar(c), { size: 'sm', online: !!p?.online, dnd: !!p?.dnd }));
      statusEl.className = 'status';
      const tp = S.typing.get(id);
      if (tp?.size) { statusEl.textContent = c.kind === 'group' ? [...tp.keys()].map(C.userName).join(', ') + ' ' + t('печатает…') : t('печатает…'); statusEl.classList.add('on'); }
      else if (c.kind === 'dm') { if (p?.deleted) statusEl.textContent = t('аккаунт удалён'); else if (p?.online) { statusEl.textContent = p.dnd ? t('не беспокоить') : t('в сети'); statusEl.classList.add('on'); } else statusEl.textContent = p?.lastSeen ? fmtLastSeen(p.lastSeen) : t('был(а) недавно'); }
      else if (c.kind === 'group') statusEl.textContent = `${c.members.length} ${plural(c.members.length, [t('участник'), t('участника'), t('участников')])}`;
      else statusEl.textContent = t('Заметки для себя');
      if (c.ttlSeconds) statusEl.textContent += ' · ⏱ ' + ttlLabel(c.ttlSeconds);
      applyTheme(chatEl, c.me.theme);
    }
    function chatMenu(x, y) {
      const c = S.convs.get(id);
      showMenu(x, y, [
        { label: t('Поиск по чату'), icon: 'search', onClick: toggleSearch },
        { label: t('Шифрование: что видит сервер'), icon: 'lock', onClick: () => import('./transparency.js').then((x) => x.openTransparency(id)) },
        { label: c.me.muted ? t('Включить уведомления') : t('Отключить уведомления'), icon: c.me.muted ? 'bell' : 'bellOff', onClick: async () => { await A.patch(`/conversations/${id}/me`, { muted: !c.me.muted }); await C.refreshConv(id); toast(c.me.muted ? t('Уведомления включены') : t('Уведомления отключены')); } },
        { label: c.me.archived ? t('Вернуть из архива') : t('В архив'), icon: 'archive', onClick: async () => { await A.patch(`/conversations/${id}/me`, { archived: !c.me.archived }); await C.refreshConv(id); } },
        { label: t('Тема чата'), icon: 'palette', onClick: () => openThemePicker(S.convs.get(id)) },
        ...(c.kind !== 'saved' ? [{ label: c.ttlSeconds ? t('Временный чат: {time}', { time: ttlLabel(c.ttlSeconds) }) : t('Временный чат (автоудаление)'), icon: 'clock', onClick: () => openTtl(S.convs.get(id)) }] : []),
        { label: t('Отложенное сообщение'), icon: 'clock', onClick: () => openSchedule(S.convs.get(id)) },
        ...(c.kind === 'group' ? [{ label: t('Создать опрос'), icon: 'poll', onClick: () => openPollCreate(S.convs.get(id)) }] : []),
        ...(c.kind === 'dm' ? ['hr', { label: t('Номер безопасности'), icon: 'shield', onClick: () => openTrust(C.peerOf(c).id) }] : []),
        ...(c.kind === 'group' ? ['hr', { label: t('О группе'), icon: 'users', onClick: openInfo }] : []),
      ]);
    }

    // ----- поиск на устройстве -----
    let searching = false;
    async function toggleSearch() {
      searching = !searching; searchBar.hidden = !searching; clear(searchBar);
      if (!searching) return;
      const inp = h('input', { type: 'search', class: 'input', placeholder: t('Поиск по сообщениям (на этом устройстве)'), 'aria-label': t('Поиск по сообщениям'), style: 'flex:1' });
      const res = h('span', { class: 'hint' });
      searchBar.append(inp, res, iconBtn('x', t('Закрыть'), toggleSearch));
      inp.focus();
      inp.addEventListener('input', debounce(async () => {
        const q = inp.value.trim().toLowerCase(); if (!q) { res.textContent = ''; return; }
        res.textContent = t('Ищу…');
        await C.loadOlder(id, { all: true });
        const hits = C.thread(id).entries.filter((e) => e.kind === 'm' && e.ok && !e.deleted && [e.payload?.body, e.payload?.caption, e.payload?.name].some((s) => typeof s === 'string' && s.toLowerCase().includes(q)));
        res.textContent = hits.length ? t('Найдено: {n}', { n: hits.length }) : t('Ничего не найдено');
        if (hits.length) { let i = hits.length - 1; scrollToMid(hits[i].mid); inp.onkeydown = (e) => { if (e.key === 'Enter') { i = (i - 1 + hits.length) % hits.length; scrollToMid(hits[i].mid); } }; }
      }, 300));
    }
    async function scrollToMid(mid) {
      let el = msgsEl.querySelector(`[data-mid="${CSS.escape(mid)}"]`);
      for (let k = 0; !el && k < 8 && C.thread(id).hasMore; k++) { await C.loadOlder(id); draw(); el = msgsEl.querySelector(`[data-mid="${CSS.escape(mid)}"]`); }
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400); }
    }

    // ----- закреплённые -----
    let pins = [];
    async function loadPins() {
      try {
        const { pins: raw } = await A.get(`/conversations/${id}`);
        const c = S.convs.get(id);
        pins = [];
        for (const m of raw) { const r = await S.messenger.decrypt(c, m); if (r.ok) pins.push({ id: m.id, mid: m.mid, payload: r.payload }); }
      } catch { pins = []; }
      drawPin();
    }
    function drawPin() {
      pinEl.hidden = !pins.length; clear(pinEl);
      if (!pins.length) return;
      const p = pins[0];
      pinEl.onclick = () => scrollToMid(p.mid);
      pinEl.append(icon('pin'), h('div', { class: 't' }, h('b', { text: t('Закреплено') + (pins.length > 1 ? ` (${pins.length})` : '') + ': ' }), C.previewOf(p.payload)));
    }

    // ----- сообщения -----
    let stick = true;
    msgsEl.addEventListener('scroll', () => {
      stick = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 80;
      jump.hidden = stick;
      if (msgsEl.scrollTop < 60) C.loadOlder(id).then(() => { const before = msgsEl.scrollHeight; draw(); msgsEl.scrollTop += msgsEl.scrollHeight - before; });
      if (stick && !document.hidden) C.markRead(S.convs.get(id));
    });
    function draw() {
      const c = S.convs.get(id); if (!c) return;
      const th = C.thread(id);
      const react = C.reactionsOf(id);
      const keep = msgsEl.scrollHeight - msgsEl.scrollTop;
      clear(msgsEl);
      if (th.loading && !th.loaded) msgsEl.append(h('div', { class: 'empty' }, h('div', { class: 'spinner', style: 'margin:auto' })));
      if (th.hasMore && th.loaded) msgsEl.append(h('div', { class: 'sys' }, h('button', { class: 'btn ghost small', onclick: async () => { await C.loadOlder(id); draw(); } }, t('Загрузить ранние сообщения'))));
      if (th.loaded && !th.entries.some((e) => e.kind === 'm')) msgsEl.append(h('div', { class: 'placeholder' }, h('div', { class: 'pill' }, icon('lock'), ' ', t('Сообщения защищены сквозным шифрованием. Напишите первым!'))));
      let day = '', prev = null, prevEl = null;
      // сообщения + события чата (звонки, подарки) по времени; события — отдельные строки, не сообщения
      const merged = th.entries.filter((e) => e.kind === 'm').map((e) => ({ at: e.createdAt, m: e }));
      for (const ev of itemsFor(id)) merged.push({ at: ev.at, ev });
      merged.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      for (const it of merged) {
        const d = new Date(it.at).toDateString();
        if (d !== day) { day = d; msgsEl.append(h('div', { class: 'day', text: fmtDay(it.at) })); prev = null; prevEl = null; }
        if (it.ev) { msgsEl.append(it.ev.kind === 'call' ? renderCall(it.ev.data, startCall) : renderGift(it.ev.data)); prev = null; continue; }
        const e = it.m;
        const grp = !!(prev && prev.senderId === e.senderId && !prev.deleted && new Date(e.createdAt) - new Date(prev.createdAt) < 5 * 60_000);
        const el = renderMsg(c, e, react.get(e.mid), grp);
        if (grp && prevEl) { el.classList.add('cont'); prevEl.classList.add('more'); }
        msgsEl.append(el); prevEl = el;
        prev = e;
      }
      if (stick) msgsEl.scrollTop = msgsEl.scrollHeight; else msgsEl.scrollTop = msgsEl.scrollHeight - keep;
      if (stick && !document.hidden) C.markRead(c);
    }

    function renderMsg(c, e, reacts, grouped) {
      const out = e.senderId === S.me.id;
      const bubble = h('div', { class: 'bubble' });
      if (!out && c.kind === 'group' && !grouped) bubble.append(h('div', { class: 'author', text: C.userName(e.senderId) }));
      if (e.deleted) bubble.append(h('div', { class: 'deleted', text: t('Сообщение удалено') }));
      else if (!e.ok) bubble.append(h('div', { class: 'undec' }, icon('lock'), ' ', e.error === 'no_key_for_envelope' ? t('Не расшифровано: нет ключа этого устройства (сообщение адресовано старому ключу)') : t('Не удалось расшифровать сообщение')));
      else {
        const p = e.payload || {};
        if (p.fwd) bubble.append(h('div', { class: 'fwd' }, h('b', { text: t('Переслано от {name}', { name: p.fwd.name || '?' }) })));
        if (p.reply) {
          const q = C.thread(id).entries.find((x) => x.mid === p.reply.mid);
          bubble.append(h('div', { class: 'reply', onclick: () => scrollToMid(p.reply.mid) }, h('b', { text: p.reply.name || '' }), h('span', { text: q?.deleted ? t('Сообщение удалено') : q?.payload ? C.previewOf(q.payload) : p.reply.preview || '…' })));
        }
        if (p.t === 'poll') bubble.append(pollCard(c, e, C.votesOf(id)));
        if (p.t === 'file') bubble.append(renderFile(p, e));
        if (p.t === 'text' || p.caption) bubble.append(h('div', { class: 'body' }, richText(p.t === 'text' ? p.body : p.caption)));
      }
      const sn = scamNote(c, e); if (sn) bubble.append(h('div', { class: 'scamnote' }, icon('shield'), ' ', sn));
      const meta = h('span', { class: 'meta' }, e.editedAt ? t('изм.') + ' ' : null, fmtClock(e.createdAt));
      if (out) {
        const st = C.statusOf(c, e);
        const tick = h('span', { class: `ticks ${st === 'read' ? 'read' : ''}`, title: { sending: t('Отправляется'), failed: t('Не отправлено'), sent: t('Отправлено'), delivered: t('Доставлено'), read: t('Прочитано') }[st] }, st === 'sending' ? '…' : st === 'failed' ? '⚠' : icon(st === 'sent' ? 'check' : 'check2', ''));
        meta.append(tick);
      }
      bubble.append(meta);
      if (e.status === 'failed') bubble.append(h('div', { class: 'row', style: 'clear:both;gap:6px;margin-top:4px' }, h('span', { class: 'error', text: e.error?.message || t('Не отправлено') }), h('button', { class: 'btn small', onclick: () => handleSendError(e) }, t('Повторить')), h('button', { class: 'btn small ghost', onclick: () => C.discard(S.convs.get(id), e) }, t('Удалить'))));
      if (reacts) {
        const row = h('div', { class: 'react' });
        for (const [emoji, set] of reacts) if (set.size) row.append(h('button', { type: 'button', class: set.has(S.me.id) ? 'mine' : '', title: [...set].map(C.userName).join(', '), onclick: () => react(e, emoji, !set.has(S.me.id)) }, `${emoji} ${set.size}`));
        if (row.firstChild) bubble.append(row);
      }
      const row = h('div', { class: `msg ${out ? 'out' : ''}`, dataset: { mid: e.mid } }, bubble);
      if (!e.deleted && e.id) {
        row.addEventListener('contextmenu', (ev) => { ev.preventDefault(); msgMenu(ev.clientX, ev.clientY, c, e); });
        let timer; row.addEventListener('touchstart', (ev) => { const tc = ev.touches[0]; timer = setTimeout(() => msgMenu(tc.clientX, tc.clientY, c, e), 500); }, { passive: true });
        for (const n of ['touchend', 'touchmove', 'touchcancel']) row.addEventListener(n, () => clearTimeout(timer), { passive: true });
        row.addEventListener('dblclick', () => beginReply(e));
      }
      return row;
    }

    // ----- вложения -----
    function renderFile(p, e) {
      if (p.uploading && !p.blob) return h('div', { class: 'file' }, h('div', { class: 'fi' }, icon('file')), h('div', null, h('div', { class: 'fn', text: p.name }), h('div', { class: 'fs', text: t('Шифрование и загрузка…') })));
      const holder = h('div', { class: 'att' });
      const isImg = /^image\/(png|jpe?g|webp|gif)$/.test(p.type), isAud = /^audio\//.test(p.type), isVid = /^video\//.test(p.type);
      const plain = () => h('div', { class: 'file' }, h('div', { class: 'fi' }, icon('file')), h('div', { class: 'grow' }, h('div', { class: 'fn', text: p.name }), h('div', { class: 'fs', text: fmtSize(p.size || 0) })), h('button', { class: 'icon-btn', type: 'button', title: t('Скачать'), 'aria-label': t('Скачать'), onclick: () => saveFile(p) }, icon('download')));
      if ((isImg || isAud || isVid) && p.size <= 12 * 1048576) {
        holder.append(h('div', { class: 'file' }, h('div', { class: 'fi' }, icon(isAud ? 'mic' : 'file')), h('div', { class: 'fs', text: t('Загрузка…') })));
        mediaUrl(p).then((url) => {
          clear(holder);
          if (isImg) holder.append(h('img', { class: 'pic', src: url, alt: p.name, onclick: () => lightbox(url), width: p.w, height: p.h }));
          else if (isAud) holder.append(h('audio', { controls: true, src: url, preload: 'metadata' }));
          else holder.append(h('video', { controls: true, src: url, preload: 'metadata', playsinline: true }));
        }).catch(() => { clear(holder).append(plain()); });
      } else holder.append(plain());
      return holder;
    }
    async function mediaUrl(p) {
      if (blobUrls.has(p.blob)) return blobUrls.get(p.blob);
      const bytes = await S.messenger.openFile(p);
      const url = URL.createObjectURL(new Blob([bytes], { type: p.type || 'application/octet-stream' }));
      blobUrls.set(p.blob, url);
      return url;
    }
    async function saveFile(p) {
      try {
        const bytes = await S.messenger.openFile(p);
        // Для скачивания всегда application/octet-stream: браузер не будет «исполнять» файл как страницу
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        const a = h('a', { href: url, download: String(p.name || 'file').replace(/[\\/:*?"<>|]/g, '_') });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } catch { toast(t('Не удалось скачать или расшифровать файл'), { error: true }); }
    }
    function lightbox(url) {
      const lb = h('div', { class: 'lightbox', role: 'dialog', 'aria-label': t('Просмотр изображения'), onclick: () => lb.remove() }, h('img', { src: url, alt: '' }));
      const esc = (ev) => { if (ev.key === 'Escape') { lb.remove(); document.removeEventListener('keydown', esc); } };
      document.addEventListener('keydown', esc); document.body.append(lb);
    }

    // ----- действия над сообщением -----
    async function react(e, emoji, onOff) {
      try { await S.messenger.sendControl(S.convs.get(id), { op: 'react', target: e.mid, emoji, on: onOff }); }
      catch (err) { handleSendError(null, err); }
    }
    function beginReply(e) { ctxState.edit = null; ctxState.reply = e; drawComposer(); composerEl.querySelector('textarea')?.focus(); }
    function beginEdit(e) { ctxState.reply = null; ctxState.edit = e; drawComposer(); const ta = composerEl.querySelector('textarea'); ta.value = e.payload.body; ta.dispatchEvent(new Event('input')); ta.focus(); }
    function msgMenu(x, y, c, e) {
      const own = e.senderId === S.me.id;
      const isAdmin = c.kind === 'group' && (c.me.role === 'owner' || c.me.role === 'admin');
      const canPin = c.kind !== 'group' || isAdmin;
      const pinned = pins.some((p) => p.id === e.id);
      showMenu(x, y, [
        ...(e.ok ? [{ emoji: EMOJI, onPick: (em) => react(e, em, true) }] : []),
        { label: t('Ответить'), icon: 'reply', onClick: () => beginReply(e) },
        ...(e.ok && e.payload?.t === 'text' ? [{ label: t('Копировать'), icon: 'copy', onClick: () => navigator.clipboard?.writeText(e.payload.body).then(() => toast(t('Скопировано'))) }] : []),
        ...(e.ok ? [{ label: t('Переслать'), icon: 'fwd', onClick: () => openForward(c, e) }] : []),
        ...(e.ok && e.id ? [{ label: t('Напомнить'), icon: 'clock', onClick: () => openRemind(c, e) }] : []),
        ...(canPin ? [{ label: pinned ? t('Открепить') : t('Закрепить'), icon: 'pin', onClick: async () => { try { pinned ? await A.del(`/conversations/${id}/pins/${e.id}`) : await A.post(`/conversations/${id}/pins`, { messageId: e.id }); } catch (er) { toast(er.message, { error: true }); } } }] : []),
        ...(own && e.ok && e.payload?.t === 'text' ? [{ label: t('Изменить'), icon: 'edit', onClick: () => beginEdit(e) }] : []),
        'hr',
        { label: t('Удалить у меня'), icon: 'trash', onClick: async () => { await A.del(`/conversations/${id}/messages/${e.id}?scope=me`); const th = C.thread(id); th.entries = th.entries.filter((x) => x !== e); emit('thread', id); } },
        ...(own || isAdmin ? [{ label: t('Удалить для всех'), icon: 'trash', danger: true, onClick: async () => { if (await confirmBox(t('Удалить для всех?'), t('Сообщение исчезнет у всех участников.'), { danger: true, ok: t('Удалить') })) { try { await A.del(`/conversations/${id}/messages/${e.id}?scope=all`); } catch (er) { toast(er.message, { error: true }); } } } }] : []),
        ...(!own ? [{ label: t('Пожаловаться'), icon: 'flag', onClick: () => openReport(e.senderId, id, e.ok ? C.previewOf(e.payload) : '', c.kind === 'group' ? 'group' : '') }] : []),
      ]);
    }
    function handleSendError(entry, err) {
      const e = err || entry?.error;
      if (entry && !err) { C.retry(S.convs.get(id), entry); return; }
      if (e?.code === 'key_changed_unverified') { openTrust(e.userId, { onAccept: () => toast(t('Ключ подтверждён. Отправьте сообщение ещё раз.')) }); return; }
      toast(e?.message || t('Не удалось отправить'), { error: true });
    }

    // ----- поле ввода -----
    function drawComposer() {
      clear(composerEl);
      const c = S.convs.get(id);
      const p = C.peerOf(c);
      if (c.kind === 'dm' && p?.deleted) { composerEl.append(h('div', { class: 'blocked', text: t('Аккаунт собеседника удалён') })); return; }
      if (c.kind === 'dm' && p?.isBlocked) { composerEl.append(h('div', { class: 'blocked' }, t('Вы заблокировали этого пользователя. '), h('button', { class: 'btn small', onclick: async () => { await A.del(`/blocks/${p.id}`); await C.refreshConv(id); S.users.delete(p.id); } }, t('Разблокировать')))); return; }
      if (c.kind === 'group' && c.permSend === 'admins' && !(c.me.role === 'owner' || c.me.role === 'admin')) { composerEl.append(h('div', { class: 'blocked', text: t('В этой группе писать могут только администраторы') })); return; }
      if (S.keyState !== 'ready') { composerEl.append(h('div', { class: 'blocked', text: t('Нет ключа шифрования на этом устройстве') })); return; }
      const ta = h('textarea', { rows: 1, placeholder: t('Сообщение'), 'aria-label': t('Сообщение'), maxlength: 8000, enterkeyhint: 'send' });
      ta.value = drafts.get(id) || '';
      const fileIn = h('input', { type: 'file', multiple: true, class: 'sr', tabindex: -1, onchange: () => { sendFiles([...fileIn.files]); fileIn.value = ''; } });
      const ctx = ctxState.reply || ctxState.edit;
      if (ctx) composerEl.append(h('div', { class: 'ctx' }, icon(ctxState.edit ? 'edit' : 'reply'), h('div', { class: 't' }, h('b', { text: ctxState.edit ? t('Изменить сообщение') : C.userName(ctx.senderId) }), h('div', { text: C.previewOf(ctx.payload) })), iconBtn('x', t('Отмена'), () => { ctxState.reply = ctxState.edit = null; ta.value = ''; drafts.delete(id); drawComposer(); })));
      const recBtn = iconBtn('mic', t('Голосовое сообщение'), () => toggleRecord(recBtn));
      const send = iconBtn('send', t('Отправить'), submit, 'sendbtn');
      composerEl.append(h('div', { class: 'line' }, iconBtn('clip', t('Прикрепить файл'), () => fileIn.click()), fileIn, ta, iconBtn('clock', t('Отложенное сообщение'), () => openSchedule(S.convs.get(id), ta.value)), recBtn, send));
      const sync = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; recBtn.hidden = !!ta.value.trim(); send.hidden = !ta.value.trim(); drafts.set(id, ta.value); };
      ta.addEventListener('input', () => { sync(); if (ta.value && Date.now() - (lastTyped.get(id) || 0) > 2500 && S.ws?.readyState === 1) { lastTyped.set(id, Date.now()); S.ws.send(JSON.stringify({ t: 'typing', convId: id, on: true })); } });
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !(matchMedia('(pointer: coarse)').matches)) { e.preventDefault(); submit(); } if (e.key === 'Escape' && ctx) { ctxState.reply = ctxState.edit = null; drawComposer(); } });
      ta.addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); sendFiles(fs); } });
      sync();
      async function submit() {
        const body = ta.value.trim(); if (!body) return;
        const cc = S.convs.get(id);
        ta.value = ''; drafts.delete(id); sync();
        try {
          if (ctxState.edit) {
            const e = ctxState.edit; ctxState.edit = null; drawComposer();
            if (body === e.payload.body) return;
            await S.messenger.edit(cc, { id: e.id, mid: e.mid, kind: e.kind, rev: e.rev }, { ...e.payload, body });
            return;
          }
          const extra = {};
          if (ctxState.reply) { const r = ctxState.reply; extra.reply = { mid: r.mid, name: C.userName(r.senderId), preview: C.previewOf(r.payload).slice(0, 80) }; ctxState.reply = null; drawComposer(); }
          stick = true;
          const en = await C.sendText(cc, body, extra);
          if (en.status === 'failed') handleSendError(null, en.error);
        } catch (er) { handleSendError(null, er); }
      }
      async function sendFiles(files) {
        const cc = S.convs.get(id);
        const max = S.config.maxUploadBytes;
        for (const f of files) {
          if (f.size > max) { toast(t('Файл «{name}» больше {mb} МБ', { name: f.name, mb: Math.round(max / 1048576) }), { error: true }); continue; }
          stick = true;
          const en = await C.sendFile(cc, await fileToBytes(f), { name: f.name || 'file', type: f.type || 'application/octet-stream' });
          if (en.status === 'failed') handleSendError(null, en.error);
        }
      }
      // перетаскивание файлов
      chatEl.ondragover = (e) => e.preventDefault();
      chatEl.ondrop = (e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); sendFiles([...e.dataTransfer.files]); } };
      // голосовые сообщения
      let rec = null;
      async function toggleRecord(btn) {
        if (rec) { rec.stop(); return; }
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast(t('Запись звука не поддерживается этим браузером'), { error: true }); return; }
        let stream;
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast(t('Нет доступа к микрофону'), { error: true }); return; }
        const chunks = []; const started = Date.now();
        const mr = new MediaRecorder(stream);
        rec = mr; btn.classList.add('danger'); btn.style.color = 'var(--danger)';
        mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        mr.onstop = async () => {
          stream.getTracks().forEach((x) => x.stop()); rec = null; btn.style.color = '';
          const dur = (Date.now() - started) / 1000;
          if (dur < 0.7) return;
          const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
          const en = await C.sendFile(S.convs.get(id), new Uint8Array(await blob.arrayBuffer()), { name: `voice-${Date.now()}.webm`, type: blob.type.split(';')[0] || 'audio/webm', dur });
          if (en.status === 'failed') handleSendError(null, en.error);
        };
        mr.start(); toast(t('Идёт запись… нажмите на микрофон, чтобы отправить'), { ms: 2500 });
      }
    }

    // ----- подписки -----
    const subs = [
      on('thread', (ev) => { if (ev.detail === id) draw(); }),
      on('timeline', (ev) => { if (ev.detail === id) draw(); }),
      on('convs', () => { if (!S.convs.has(id)) return; drawHead(); }),
      on('typing', (ev) => { if (ev.detail === id) drawHead(); }),
      on('pins', (ev) => { if (ev.detail === id) loadPins(); }),
      on('conv-changed', (ev) => { if (ev.detail === id) { drawHead(); drawComposer(); } }),
      on('keystate', () => drawComposer()),
    ];
    cleanup.push(...subs);
    const vis = () => { if (!document.hidden && S.activeId === id) C.markRead(S.convs.get(id)); };
    document.addEventListener('visibilitychange', vis); cleanup.push(() => document.removeEventListener('visibilitychange', vis));

    drawHead(); drawComposer();
    loadTimeline(id);
    await C.openThread(id);
    stick = true; draw(); loadPins();
    if (conv.kind === 'dm') {
      // предупреждение о смене ключа собеседника
      try {
        const tr = await S.messenger.trustOf(C.peerOf(conv).id);
        S.trust.set(C.peerOf(conv).id, tr);
        const sb = scamBanner(C.peerOf(conv)); if (sb) banner.append(sb);
        if (tr.state === 'changed') banner.append(h('div', { class: 'banner' }, icon('shield'), h('div', { class: 'grow', text: t('Ключ шифрования собеседника изменился. Возможно, он сменил устройство или переустановил приложение. Сверьте номер безопасности.') }), h('button', { class: 'btn small', onclick: () => openTrust(C.peerOf(conv).id, { onAccept: () => clear(banner) }) }, t('Проверить'))));
      } catch { /* у собеседника ещё нет ключа */ }
    }
  }

  function placeholder() { return h('div', { class: 'placeholder' }, h('div', null, h('div', { class: 'pill' }, icon('lock'), ' ', t('Выберите чат или найдите человека, чтобы начать переписку')))); }

  // ----- глобальные подписки -----
  const subs = [on('convs', () => { drawTabs(); drawList(); }), on('folders', () => { drawTabs(); drawList(); }), on('counters', () => { drawBell(); drawList(); }), on('me', () => restr.draw()),
    on('reminder', (ev) => { const cid = ev.detail?.convId; if (cid && S.convs.has(cid)) select(cid); }),
    on('scheduled', () => {}), on('presence', () => { drawList(); if (S.activeId) emit('conv-changed', S.activeId); })];
  loadFolders(); drawBell();
  drawTabs(); drawList();
  if (S.activeId) showChat(S.activeId); else chatEl.append(placeholder());
  return { select, startDm, destroy: () => { subs.forEach((f) => f()); cleanup.forEach((f) => f()); } };
}
