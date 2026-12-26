// Точка входа: загрузка конфигурации, маршрутизация экранов, WebSocket, жизненный цикл сеанса.
import { h, clear, toast, modal } from './ui.js';
import { t, setLang, detectLang, getLang, isLang } from './i18n.js';
import { loadCounters, refreshMe, describeNotice } from './notices.js';
import { S, prefs, applyPrefs, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { createKeystore, idbBackend, memoryBackend } from './keystore.js';
import { createMessenger } from './messaging.js';
import { withLanding } from './landing.js';
import { renderLogin, renderRegister, renderForgot, renderReset, renderVerify, renderKeyRestore } from './auth.js';
import { renderMain } from './chat-ui.js';
import { openSettings } from './settings.js';
import { openAdmin } from './admin.js';
import { createCalls } from './calls.js';
import { initNotifications } from './notify.js';
import { resyncPush, disablePush, pushSupport, enablePush } from './push.js';
import { loadTimeline, resetTimeline } from './timeline.js';
import { showReceived } from './gifts.js';
import { sfx } from './sounds.js';
import { renderLegal } from './legal.js';
import { openSupport } from './social.js';

let invite=location.hash.match(/^#\/chess\/([a-f0-9]{10})$/i)?.[1];
const root = document.getElementById('app');
let main = null;
let calls = null;
let stopNotify = null;
let reconnectTimer = null;
let wsTries = 0;
let wsEverUp = false;

setLang(detectLang());
applyPrefs();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('/sw.js').catch(() => {});

export function go(path) {
  history.pushState(null, '', path);
  route();
}
window.addEventListener('popstate', route);
document.addEventListener('gvm-relang', () => { if (S.me) location.reload(); else route(); });
/** Язык аккаунта главнее языка браузера: хранится на сервере и сохраняется после выхода и входа. */
function applyAccountLang(me) { if (me?.lang && isLang(me.lang) && me.lang !== getLang()) setLang(me.lang); }

async function boot() {
  try {
    S.config = await A.get('/config');
  } catch {
    clear(root).append(h('div', { class: 'auth' }, h('div', { class: 'auth-card' }, h('h1', { text: t('Нет соединения') }), h('p', { text: t('Не удалось связаться с сервером. Бесплатный хостинг может «просыпаться» до минуты — попробуйте ещё раз.') }), h('button', { class: 'btn block', onclick: () => location.reload() }, t('Повторить')))));
    return;
  }
  try { S.me = (await A.get('/auth/me')).user; } catch { S.me = null; }
  applyAccountLang(S.me);
  route();
}

async function route() {
  const path = location.pathname;
  const q = new URLSearchParams(location.search);
  const opts = { go, onAuth: startSession };
  teardownMain();
  if (path === '/terms' || path === '/privacy') return renderLegal(root, path.slice(1), { go });
  if (path === '/verify-email') return renderVerify(root, { token: q.get('token') || '', go });
  if (path === '/reset-password') return renderReset(root, { token: q.get('token') || '', go });
  if (S.me) {
    if (path === '/forgot' || path === '/register') return go('/');
    return startSession(S.me);
  }
  if (path === '/register') { await renderRegister(root, opts); return withLanding(root, { go, cta: false }); }
  if (path === '/forgot') return renderForgot(root, opts);
  await renderLogin(root, { ...opts, notice: S.config.announcement || null });
  withLanding(root, { go });
}

async function openKeystore(userId) {
  let be;
  try { be = await idbBackend(); } catch { be = memoryBackend(); toast(t('Хранилище браузера недоступно: ключи будут жить только до закрытия вкладки.'), { error: true, ms: 7000 }); }
  return createKeystore(be, userId);
}

async function startSession(user, { fresh = false } = {}) {
  S.me = user;
  applyAccountLang(user);
  clear(root).append(h('div', { class: 'boot' }, h('div', { class: 'spinner' })));
  if (location.pathname !== '/' && !location.pathname.startsWith('/u/')) history.replaceState(null, '', '/');
  S.keystore = await openKeystore(user.id);
  S.messenger = createMessenger({ api: A.messengerApi, keystore: S.keystore, me: { id: user.id } });
  try {
    S.keyState = await S.messenger.init();
  } catch (e) {
    toast(e.message, { error: true });
    S.keyState = 'restore_needed';
  }
  if (S.keyState !== 'ready') {
    return renderKeyRestore(root, { onDone: async () => { S.keyState = await S.messenger.init(); if (S.keyState === 'ready') startSession(S.me); }, onLogout: logout });
  }
  try { await C.loadConversations(); } catch (e) { toast(e.message, { error: true }); }
  calls = createCalls();
  loadCounters();
  mountMain();
  if(invite){
    const room=invite;
    invite=null;
    history.replaceState(null,'','/');
    import('./games.js').then(({openGames})=>openGames('chess',room));
  }
  connectWs();
  resyncPush(); setTimeout(askPush, 4000);
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.t === 'push-resync') resyncPush(); });
  stopNotify = initNotifications((url) => { const m = url.match(/#\/c\/(\d+)/); if (m) main.select(Number(m[1])); });
  const m = location.hash.match(/^#\/c\/(\d+)/);
  if (m && S.convs.has(Number(m[1]))) main.select(Number(m[1]));
  const u = location.pathname.match(/^\/u\/([\w]{3,32})$/);
  if (u) openByUsername(u[1]);
  if (S.config.announcement) toast('📢 ' + S.config.announcement, { ms: 9000 });
  A.get('/key-backup').then((r) => { if (!r.backup) setTimeout(() => { if (S.me && !document.querySelector('.overlay')) toast(t('Сделайте резервную копию ключей: Меню → Настройки → Шифрование. Иначе при потере устройства история будет недоступна.'), { ms: 6000 }); }, 3500); }).catch(() => {});
  if (fresh) toast(t('Аккаунт создан. Ключи шифрования сохранены на этом устройстве.'));
}

async function openByUsername(name) {
  try {
    const { user } = await A.get(`/users/by-username/${encodeURIComponent(name)}`);
    history.replaceState(null, '', '/');
    if (user.self) return;
    await main.startDm(user.id);
  } catch (e) { toast(e.message, { error: true }); history.replaceState(null, '', '/'); }
}

document.addEventListener('gvm-open-settings', () => openSettings({ onLogout: (silent) => logout(silent), onMeChanged: () => { emit('convs'); } }));

function mountMain() {
  clear(root);
  main = renderMain(root, {
    onSettings: () => openSettings({ onLogout: (silent) => logout(silent), onMeChanged: () => { emit('convs'); } }),
    onAdmin: openAdmin,
    onLogout: () => logout(),
    startCall: (convId, video) => calls.start(convId, video),
  });
}
function teardownMain() {
  main?.destroy?.(); main = null;
  stopNotify?.(); stopNotify = null;
}

/** Один раз за аккаунт на устройстве предлагаем включить фоновые уведомления (разрешение браузер спросит только после нажатия кнопки). */
function askPush() {
  try {
    const sup = pushSupport(), key = `pushAsked.${S.me?.id}`;
    if (!S.me || !sup.ok || sup.needsInstall || Notification.permission !== 'default' || prefs.get(key, '0') === '1') return;
    prefs.set(key, '1');
    modal({
      title: t('Получать сообщения, даже когда сайт закрыт?'),
      body: h('div', { class: 'stack' },
        h('p', { text: t('Мы покажем уведомление, когда вам напишут и вас нет в сети: кто пишет и что именно.') }),
        h('p', { class: 'hint', text: t('Сообщения остаются зашифрованными: текст расшифровывается только на этом устройстве. Изменить подробности или выключить можно в Настройках → Уведомления.') })),
      actions: [{ label: t('Не сейчас'), kind: 'sec' }, { label: t('Включить'), kind: '', onClick: async () => { const r = await enablePush('full'); toast(r.ok ? t('Фоновые уведомления включены') : t('Не удалось включить уведомления'), { error: !r.ok }); } }],
    });
  } catch { /* ignore */ }
}

async function logout(silent) {
  try { calls?.hangup(); } catch { /* звонка нет */ }
  resetTimeline();
  try { await disablePush({ forget: false }); } catch { /* ignore */ } // уведомления этого аккаунта не должны приходить после выхода
  try { if (!silent) await A.post('/auth/logout'); } catch { /* уже вышли */ }
  clearTimeout(reconnectTimer);
  if (S.ws) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
  teardownMain();
  S.me = null; S.convs.clear(); S.threads.clear(); S.users.clear(); S.activeId = null; S.trust.clear();
  history.replaceState(null, '', '/');
  route();
}

// ---------- WebSocket ----------
function connectWs() {
  clearTimeout(reconnectTimer);
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  S.ws = ws;
  ws.onopen = async () => {
    S.wsUp = true; wsTries = 0;
    if (wsEverUp) { // после обрыва связи — дозагружаем пропущенное
      await C.loadConversations().catch(() => {});
      S.threads.clear();
      if (S.activeId && S.convs.has(S.activeId)) main?.select(S.activeId);
    }
    wsEverUp = true;
    document.documentElement.classList.remove('offline');
  };
  ws.onmessage = (e) => { let ev; try { ev = JSON.parse(e.data); } catch { return; } handleEvent(ev).catch((er) => console.error('[ws]', er)); };
  ws.onclose = (e) => {
    if(e.code===4012) return location.replace('/');
    S.wsUp = false;
    if (!S.me) return;
    if (e.code === 4001 || e.code === 1008) { // сеанс завершён на сервере
      A.get('/auth/me').then((r) => { if (!r.user) { toast(t('Сеанс завершён. Войдите снова.')); logout(true); } else scheduleReconnect(); }).catch(scheduleReconnect);
      return;
    }
    scheduleReconnect();
  };
  const ping = setInterval(() => { if (ws.readyState === 1) ws.send('{"t":"ping"}'); else if (ws.readyState > 1) clearInterval(ping); }, 25_000);
}
function scheduleReconnect() {
  document.documentElement.classList.add('offline');
  reconnectTimer = setTimeout(connectWs, Math.min(15_000, 700 * 2 ** Math.min(wsTries++, 5)));
}

async function handleEvent(ev) {
  switch (ev.t) {
    case 'chess': return emit('chess', ev);
    case 'message': return C.onMessage(ev.convId, ev.message);
    case 'edited': return C.onEdited(ev.convId, ev.message);
    case 'deleted': return C.onDeleted(ev.convId, ev.messageId);
    case 'receipt': return C.onReceipt(ev);
    case 'read': { const c = S.convs.get(ev.convId); if (c) { c.me.lastReadSeq = Math.max(c.me.lastReadSeq, ev.readSeq); if (c.lastSeq <= ev.readSeq) c.unread = 0; emit('convs'); } return; }
    case 'typing': return C.setTyping(ev.convId, ev.userId, ev.on);
    case 'presence': case 'user': {
      const u = await C.getUser(ev.id, { fresh: true });
      for (const c of S.convs.values()) for (const m of c.members) if (m.userId === ev.id) m.user = u;
      emit('presence', ev.id); emit('convs'); return;
    }
    case 'key': S.trust.delete(ev.id); return;
    case 'conv': await C.refreshConv(ev.id); emit('conv-changed', ev.id); return;
    case 'invited': { const c = await C.refreshConv(ev.convId); if (c) toast(t('Вас добавили в чат «{name}»', { name: C.convTitle(c) })); return; }
    case 'removed': { const c = S.convs.get(ev.convId); C.dropConv(ev.convId); if (c) toast(t('Вы больше не участник чата «{name}»', { name: C.convTitle(c) })); return; }
    case 'pins': return emit('pins', ev.convId);
    case 'refresh': await refreshMe(); return C.loadConversations();
    case 'refresh_me': await refreshMe(); if (ev.note === 'verified') { sfx.play('verify'); toast(t('Ваш аккаунт верифицирован!'), { ms: 8000 }); } else if (ev.note === 'verify_rejected') toast(t('Заявка на верификацию отклонена'), { ms: 8000 }); return emit('convs');
    case 'support': document.dispatchEvent(new Event('gvm-support')); sfx.play('pop'); toast(t('Новое сообщение в поддержке'), { ms: 6000 }); return;
    case 'nft_sold': sfx.play('nftdeal'); toast(t('Ваш NFT продан за {n} GVAM', { n: ev.price ?? '' }), { ms: 7000 }); document.dispatchEvent(new Event('gvm-wallet')); return;
    case 'nft_received': sfx.play('gift'); toast(t('Вам передали NFT'), { ms: 7000 }); document.dispatchEvent(new Event('gvm-wallet')); return;
    case 'verify_request': case 'admin_report': sfx.play('pop'); toast(t('Новое обращение для администрации'), { ms: 6000 }); return;
    case 'notice': {
      await refreshMe(); loadCounters();
      if (ev.kind && ['sanction', 'warning', 'sanction_revoked', 'sanction_expired', 'news', 'coins'].includes(ev.kind)) {
        try { const { items } = await A.get('/notices'); const n = items.find((x) => !x.read && x.kind === (ev.kind)); if (n) toast(describeNotice(n).text, { ms: 9000 }); } catch { /* не критично */ }
      }
      return;
    }
    case 'news': return loadCounters();
    case 'scheduled': toast(t('Отложенное сообщение отправлено')); return emit('scheduled');
    case 'reminder': { toast(t('Напоминание о сообщении'), { ms: 8000 }); loadCounters(); return emit('reminder', ev); }
    case 'purged': { S.threads.delete(ev.convId); const c = S.convs.get(ev.convId); if (c) { await C.refreshConv(ev.convId); emit('conv-changed', ev.convId); if (S.activeId === ev.convId) main?.select(ev.convId); } return; }
    case 'sig': return calls?.onSig(ev);
    case 'sig-fail': return calls?.onSigFail(ev);
    // управляющий слой звонков (состояние ведёт сервер)
    case 'call-ring': return calls?.onRing(ev);
    case 'call-ack': return calls?.onAck(ev);
    case 'call-fail': return calls?.onFail(ev);
    case 'call-state': return calls?.onState(ev);
    case 'call-ended': return calls?.onEnded(ev);
    case 'call-sync': return calls?.onSync(ev);
    case 'call-need-offer': return calls?.onNeedOffer(ev);
    // подарки и кошелёк
    case 'gift': document.dispatchEvent(new Event('gvm-wallet')); return showReceived(ev);
    case 'gift-revoked': case 'wallet': document.dispatchEvent(new Event('gvm-wallet')); return emit('wallet');
    case 'timeline': return loadTimeline(ev.convId, true);
    default:
  }
}

boot();
