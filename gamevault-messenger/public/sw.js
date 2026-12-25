// Service worker: делает сайт устанавливаемым, показывает уведомления и принимает Web Push.
// Содержимое сообщений не кэшируется. Текст push расшифровывается здесь, на устройстве (см. sw-crypto.js).
importScripts('/sw-crypto.js');

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// Хранилище ключей этого сайта (то же, что использует страница). Если базы нет — ничего не создаём.
function openKeys() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open('gvm-keys', 1);
    rq.onupgradeneeded = () => { try { rq.transaction.abort(); } catch (e) { /* ignore */ } };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
    rq.onblocked = () => rej(new Error('blocked'));
  });
}
async function idbBackend() {
  const db = await openKeys();
  return {
    get: (store, key) => new Promise((res, rej) => {
      const rq = db.transaction(store, 'readonly').objectStore(store).get(key);
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    }),
    close: () => db.close(),
  };
}

async function onPush(event) {
  let p = null;
  try { p = event.data ? event.data.json() : null; } catch (e) { p = null; }
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  // Если сайт открыт и виден, уведомление покажет сама страница
  if (wins.some((c) => c.visibilityState === 'visible' && c.focused)) return;
  let be = null, info;
  try { be = await idbBackend(); info = await self.GVMPush.describePush(be, p); } catch (e) { info = await self.GVMPush.describePush({ get: async () => null }, p); } finally { try { be && be.close(); } catch (e) { /* ignore */ } }
  const tag = p && p.convId ? `c${p.convId}` : 'gvm';
  const prev = (await self.registration.getNotifications({ tag })).reduce((n, x) => Math.max(n, (x.data && x.data.count) || 1), 0);
  const count = prev + 1;
  await self.registration.showNotification(count > 1 ? `${info.title} (${count})` : info.title, {
    body: info.body, tag, renotify: true, icon: '/icon.svg', badge: '/icon.svg',
    timestamp: p && p.at ? Date.parse(p.at) || Date.now() : Date.now(),
    data: { url: p && p.convId ? `/#/c/${p.convId}` : '/', count },
  });
}
self.addEventListener('push', (e) => e.waitUntil(onPush(e)));

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) { c.postMessage({ t: 'open', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});

// Браузер сам обновил подписку: просим страницу заново зарегистрировать её на сервере
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => list.forEach((c) => c.postMessage({ t: 'push-resync' }))));
});
