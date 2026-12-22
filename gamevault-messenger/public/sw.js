// Service worker GameVault Messenger (модульный): делает сайт устанавливаемым, показывает фоновые push-уведомления и открывает чат по клику.
// Содержимое сообщений не кэшируется. Текст в уведомлении расшифровывается здесь, на устройстве, ключом из IndexedDB;
// сервер присылает только имя отправителя и зашифрованный конверт (см. docs/PUSH.md).
import { idbBackend, createKeystore } from './js/keystore.js';
import { openPush } from './js/push-open.js';
import { getPushSettings } from './js/push-store.js';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

async function onPush(e) {
  let data;
  try { data = e.data.json(); } catch { return; }
  if (!data || data.t !== 'msg' || !Number.isInteger(data.convId)) return;
  // Если пользователь прямо сейчас смотрит на сайт — уведомление не нужно (сообщение и так видно)
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (wins.some((w) => w.visibilityState === 'visible' && w.focused)) return;
  const cfg = await getPushSettings();
  const fetchPub = async (uid, kid) => {
    const r = await fetch(`/api/keys/${encodeURIComponent(uid)}/${encodeURIComponent(kid)}`, { credentials: 'same-origin', headers: { 'X-Requested-With': 'gamevault' } });
    if (!r.ok) throw new Error('key');
    return (await r.json()).publicJwk;
  };
  let keystore = null;
  try { keystore = createKeystore(await idbBackend(), data.to); } catch { /* IndexedDB недоступен */ }
  const n = await openPush(data, { keystore, fetchPub, showText: !!cfg.showText && !!keystore, strings: cfg.strings || {} });
  await self.registration.showNotification(n.title, { body: n.body, tag: n.tag, renotify: true, icon: '/icon.svg', badge: '/icon.svg', data: { url: n.url } });
}
self.addEventListener('push', (e) => e.waitUntil(onPush(e)));

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) { c.postMessage({ t: 'open', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
