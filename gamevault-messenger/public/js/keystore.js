// Хранилище ключей устройства. Приватные ключи лежат в IndexedDB в зашифрованном виде:
// каждый приватный JWK зашифрован неизвлекаемым AES-ключом устройства (CryptoKey нельзя прочитать из JS).
// Это защищает от копирования базы с диска и от простого чтения IndexedDB, но НЕ от вредоносного скрипта на странице (XSS) —
// поэтому на сайте включена строгая CSP без inline-скриптов.
import { generateIdentity, openIdentity, b64u, unb64u } from './crypto.js';

const DB = 'gvm-keys';

function idb() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open(DB, 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      d.createObjectStore('device'); // userId -> CryptoKey (AES-GCM, extractable:false)
      d.createObjectStore('keys'); // `${userId}:${keyId}` -> запись
      d.createObjectStore('peers'); // `${userId}:${peerId}` -> закреплённый ключ собеседника (TOFU)
    };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
const tx = (db, store, mode, fn) =>
  new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out?.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });

/** Память вместо IndexedDB — для тестов и приватных режимов, где IndexedDB недоступен. */
export function memoryBackend() {
  const stores = { device: new Map(), keys: new Map(), peers: new Map() };
  return {
    get: async (s, k) => stores[s].get(k),
    put: async (s, k, v) => void stores[s].set(k, v),
    del: async (s, k) => void stores[s].delete(k),
    all: async (s, prefix) => [...stores[s].entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v),
  };
}
export async function idbBackend() {
  const db = await idb();
  return {
    get: (s, k) => tx(db, s, 'readonly', (st) => st.get(k)),
    put: (s, k, v) => tx(db, s, 'readwrite', (st) => st.put(v, k)),
    del: (s, k) => tx(db, s, 'readwrite', (st) => st.delete(k)),
    all: (s, prefix) =>
      new Promise((res, rej) => {
        const out = [];
        const t = db.transaction(s, 'readonly');
        const rq = t.objectStore(s).openCursor();
        rq.onsuccess = () => {
          const c = rq.result;
          if (!c) return res(out);
          if (String(c.key).startsWith(prefix)) out.push(c.value);
          c.continue();
        };
        rq.onerror = () => rej(rq.error);
      }),
  };
}

/** Хранилище ключей одного аккаунта. */
export function createKeystore(backend, userId) {
  const subtle = globalThis.crypto.subtle;
  let deviceKey = null;
  const opened = new Map(); // keyId -> готовый ключ

  async function dk() {
    if (deviceKey) return deviceKey;
    deviceKey = await backend.get('device', String(userId));
    if (!deviceKey) {
      deviceKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await backend.put('device', String(userId), deviceKey);
    }
    return deviceKey;
  }
  const context = id => new TextEncoder().encode(JSON.stringify(['gvm-device-v2',String(userId),id]));
  async function wrap(privJwk,id) {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData:context(id) }, await dk(), new TextEncoder().encode(JSON.stringify(privJwk)));
    return { v:2, iv: b64u(iv), ct: b64u(ct) };
  }
  async function unwrap(w,id) {
    if(w.v!==undefined && w.v!==2) throw new Error('Unsupported key storage version');
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64u(w.iv), ...(w.v===2?{additionalData:context(id)}:{}) }, await dk(), unb64u(w.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }
  const kk = (keyId) => `${userId}:${keyId}`;

  async function save(rec, current) {
    await backend.put('keys', kk(rec.keyId), { keyId: rec.keyId, pubJwk: rec.pubJwk, wrapped: await wrap(rec.privJwk,rec.keyId), current: !!current, createdAt: rec.createdAt || Date.now() });
  }

  return {
    /** Текущий ключ или null (новое устройство без ключей). */
    async current() {
      const all = await backend.all('keys', `${userId}:`);
      const cur = all.filter((r) => r.current).sort((a, b) => b.createdAt - a.createdAt)[0];
      return cur ? this.get(cur.keyId) : null;
    },
    /** Любой ключ из связки (старые нужны, чтобы читать прошлые сообщения). */
    async get(keyId) {
      if (opened.has(keyId)) return opened.get(keyId);
      const r = await backend.get('keys', kk(keyId));
      if (!r) return null;
      const id = await openIdentity({ keyId: r.keyId, pubJwk: r.pubJwk, privJwk: await unwrap(r.wrapped,keyId) });
      opened.set(keyId, id);
      return id;
    },
    async create() {
      const rec = await generateIdentity();
      const all = await backend.all('keys', `${userId}:`);
      for (const r of all) if (r.current) await backend.put('keys', kk(r.keyId), { ...r, current: false });
      await save({ ...rec, createdAt: Date.now() }, true);
      return this.get(rec.keyId);
    },
    /** Записи для резервной копии (содержат приватные ключи — только для exportBackup!). */
    async exportRecords() {
      const all = await backend.all('keys', `${userId}:`);
      const out = [];
      for (const r of all) out.push({ keyId: r.keyId, pubJwk: r.pubJwk, privJwk: await unwrap(r.wrapped,r.keyId), current: r.current, createdAt: r.createdAt });
      return out;
    },
    async importRecords(records) {
      // Validate every identity before replacing the current one.
      if(!Array.isArray(records) || !records.length || records.filter(r=>r.current).length>1 ||
         new Set(records.map(r=>r.keyId)).size!==records.length) throw new Error('Invalid key backup');
      for(const r of records) await openIdentity(r);
      const all = await backend.all('keys', `${userId}:`);
      for (const r of all) if (r.current) await backend.put('keys', kk(r.keyId), { ...r, current: false });
      const cur = records.find((r) => r.current) || records[0];
      for (const r of records) await save(r, r.keyId === cur.keyId);
      opened.clear();
    },
    async wipe() {
      for (const r of await backend.all('keys', `${userId}:`)) await backend.del('keys', kk(r.keyId));
      for (const r of await backend.all('peers', `${userId}:`)) await backend.del('peers', `${userId}:${r.peerId}`);
      await backend.del('device', String(userId));
      deviceKey = null;
      opened.clear();
    },

    // ----- Закрепление ключей собеседников (TOFU: доверие при первом знакомстве) -----
    async pinned(peerId) {
      return (await backend.get('peers', `${userId}:${peerId}`)) || null;
    },
    async pin(peerId, keyId, { verified = false } = {}) {
      await backend.put('peers', `${userId}:${peerId}`, { peerId, keyId, verified, at: Date.now() });
    },
  };
}
