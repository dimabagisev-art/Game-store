// Небольшое хранилище настроек пуш-уведомлений в IndexedDB: service worker не видит localStorage, а ему нужно знать,
// показывать ли текст и на каком языке писать «Новое сообщение». Ключей шифрования здесь нет.
const DB = 'gvm-push';
const open = () => new Promise((res, rej) => {
  const rq = indexedDB.open(DB, 1);
  rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
  rq.onsuccess = () => res(rq.result);
  rq.onerror = () => rej(rq.error);
});
export async function getPushSettings() {
  try {
    const db = await open();
    return await new Promise((res) => { const rq = db.transaction('kv').objectStore('kv').get('settings'); rq.onsuccess = () => res(rq.result || {}); rq.onerror = () => res({}); });
  } catch { return {}; }
}
export async function setPushSettings(v) {
  try {
    const db = await open();
    await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, 'settings'); t.oncomplete = res; t.onerror = () => rej(t.error); });
  } catch { /* приватный режим — останется общий текст */ }
}
