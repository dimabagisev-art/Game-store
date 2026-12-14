// Минимальный service worker: делает сайт устанавливаемым и показывает уведомления. Содержимое сообщений не кэшируется.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) { c.postMessage({ t: 'open', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
