// GameVault Messenger — сквозное шифрование (E2EE) на стандартном WebCrypto. Без самописных примитивов.
// Один и тот же модуль работает в браузере и в Node 22 (для автотестов).
//
// Схема (подробности и ограничения — в docs/SECURITY.md):
//  • Долговременный ключ устройства-аккаунта: ECDH P-256. keyId = SHA-256("x.y")[0..16] в base64url.
//  • Каждое сообщение шифруется ОТДЕЛЬНО для каждого получателя и для себя (в группе — по одному конверту на участника):
//      ключ = HKDF-SHA256( ECDH(эфемерный_приватный, получатель) ‖ ECDH(приватный_отправителя, получатель),
//                          соль, "gvm-msg-v1" ‖ rk ‖ sk ),   шифр = AES-256-GCM.
//    Эфемерная часть даёт новый ключ на каждое сообщение, статическая — аутентификацию отправителя.
//  • В AAD (аутентифицируемые данные) входят: чат, id сообщения, тип, ревизия, отправитель, получатель и id ключей.
//    Сервер не может перенести конверт в другой чат, к другому сообщению или адресату — расшифровка не пройдёт.
//  • НЕТ двойного храповика (Double Ratchet): при компрометации приватного ключа открываются и прошлые сообщения,
//    адресованные этому ключу. Это не протокол Signal — честное ограничение, см. документацию.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- base64url ----------
export function b64u(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const concat = (...a) => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of a) { out.set(x, o); o += x.length; }
  return out;
};

// ---------- Ключи ----------
export async function keyIdOf(pubJwk) {
  const h = new Uint8Array(await subtle.digest('SHA-256', enc.encode(`${pubJwk.x}.${pubJwk.y}`)));
  return b64u(h.subarray(0, 16));
}
export const cleanPub = (j) => ({ kty: 'EC', crv: 'P-256', x: j.x, y: j.y });

/** Создаёт новую пару ключей. privJwk хранится только на устройстве (см. keystore.js). */
export async function generateIdentity() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pubJwk = cleanPub(await subtle.exportKey('jwk', kp.publicKey));
  const privJwk = await subtle.exportKey('jwk', kp.privateKey);
  return { keyId: await keyIdOf(pubJwk), pubJwk, privJwk };
}
const importPub = (jwk) => subtle.importKey('jwk', cleanPub(jwk), { name: 'ECDH', namedCurve: 'P-256' }, true, []);
const importPriv = (jwk) => subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);

/** Готовая к работе запись ключа: приватный ключ импортирован как неизвлекаемый CryptoKey. */
export async function openIdentity(rec) {
  if(!rec?.privJwk?.d || rec.pubJwk?.d || rec.privJwk.x!==rec.pubJwk?.x ||
      rec.privJwk.y!==rec.pubJwk?.y || await keyIdOf(rec.pubJwk)!==rec.keyId)
    throw new Error('Invalid key record');
  return { keyId: rec.keyId, pubJwk: rec.pubJwk, priv: await importPriv(rec.privJwk) };
}

// ---------- Контекст (AAD) ----------
export const aadFor = ({ convId, mid, kind, rev = 0, senderId, recipientId, rk, sk }) =>
  enc.encode(JSON.stringify(['gvm1', convId, mid, kind, rev, senderId, recipientId, rk, sk]));

// ---------- Дополнение до 64 байт (скрывает точную длину) ----------
function pad(bytes) {
  const total = Math.ceil((bytes.length + 4) / 64) * 64;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
}
function unpad(bytes) {
  const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  if (n > bytes.length - 4) throw new Error('bad padding');
  return bytes.subarray(4, 4 + n);
}

async function deriveKey(dh1, dh2, salt, rk, sk) {
  const ikm = await subtle.importKey('raw', concat(new Uint8Array(dh1), new Uint8Array(dh2)), 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(`gvm-msg-v1|${rk}|${sk}`) },
    ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

/**
 * Шифрует объект для одного получателя.
 * me = { keyId, priv } (из openIdentity); recipient = { keyId, pubJwk }; ctx = { convId, mid, kind, rev, senderId, recipientId }.
 */
export async function sealFor(me, recipient, payload, ctx) {
  if(await keyIdOf(recipient.pubJwk)!==recipient.keyId) throw new Error('recipient key mismatch');
  const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const rpub = await importPub(recipient.pubJwk);
  const dh1 = await subtle.deriveBits({ name: 'ECDH', public: rpub }, eph.privateKey, 256);
  const dh2 = await subtle.deriveBits({ name: 'ECDH', public: rpub }, me.priv, 256);
  const salt = rand(32);
  const iv = rand(12);
  const key = await deriveKey(dh1, dh2, salt, recipient.keyId, me.keyId);
  const aad = aadFor({ ...ctx, rk: recipient.keyId, sk: me.keyId });
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, pad(enc.encode(JSON.stringify(payload))));
  const ephRaw = await subtle.exportKey('raw', eph.publicKey);
  return { v: 1, e: b64u(ephRaw), s: b64u(salt), i: b64u(iv), c: b64u(ct), rk: recipient.keyId, sk: me.keyId };
}

/**
 * Расшифровывает конверт. me — ключ получателя (его keyId должен совпасть с env.rk),
 * senderPubJwk — публичный ключ, соответствующий env.sk (клиент проверяет это сам).
 */
export async function openEnvelope(me, env, senderPubJwk, ctx) {
  if (!env || env.v !== 1) throw new Error('unsupported envelope');
  if (env.rk !== me.keyId) throw new Error('envelope is for another key');
  if ((await keyIdOf(senderPubJwk)) !== env.sk) throw new Error('sender key mismatch');
  if(unb64u(env.i).length!==12 || unb64u(env.s).length!==32 || unb64u(env.e).length!==65)
    throw new Error('Invalid envelope parameters');
  const eph = await subtle.importKey('raw', unb64u(env.e), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const spub = await importPub(senderPubJwk);
  const dh1 = await subtle.deriveBits({ name: 'ECDH', public: eph }, me.priv, 256);
  const dh2 = await subtle.deriveBits({ name: 'ECDH', public: spub }, me.priv, 256);
  const key = await deriveKey(dh1, dh2, unb64u(env.s), env.rk, env.sk);
  const aad = aadFor({ ...ctx, rk: env.rk, sk: env.sk });
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64u(env.i), additionalData: aad }, key, unb64u(env.c));
  return JSON.parse(dec.decode(unpad(new Uint8Array(pt))));
}

/** Конверты для всех участников (включая себя). recipients: [{ userId, keyId, pubJwk }]. Возвращает { [userId]: envelope }. */
export async function sealForAll(me, meUserId, recipients, payload, base) {
  const out = {};
  for (const r of recipients) {
    out[r.userId] = await sealFor(me, r, payload, { ...base, senderId: meUserId, recipientId: r.userId });
  }
  return out;
}

// ---------- Файлы ----------
/** Шифрует файл случайным ключом. Ключ и nonce кладутся внутрь E2EE-сообщения, на сервер уходит только шифртекст. */
export async function encryptFile(bytes) {
  const raw = rand(32);
  const iv = rand(12);
  const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { key: b64u(raw), iv: b64u(iv), data: new Uint8Array(ct) };
}
export async function decryptFile(data, keyB64, ivB64) {
  const key = await subtle.importKey('raw', unb64u(keyB64), 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: unb64u(ivB64) }, key, data));
}

// ---------- Номер безопасности (сверка ключей голосом / по QR) ----------
export async function safetyNumber(pubA, pubB) {
  const ids = [`${pubA.x}.${pubA.y}`, `${pubB.x}.${pubB.y}`].sort();
  let h = enc.encode(`gvm-safety-v1|${ids[0]}|${ids[1]}`);
  for (let i = 0; i < 1000; i++) h = new Uint8Array(await subtle.digest('SHA-256', h));
  let digits = '';
  for (let i = 0; i < 12; i++) {
    const n = ((h[i * 2] << 8) | h[i * 2 + 1]) % 100000;
    digits += String(n).padStart(5, '0');
  }
  return digits.match(/.{5}/g).join(' ');
}

// ---------- Резервная копия ключей (шифруется парольной фразой на устройстве) ----------
const PBKDF2_ITER = 600_000;
async function passKey(pass, salt, iter) {
  const base = await subtle.importKey('raw', enc.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
/** records: [{ keyId, pubJwk, privJwk, current }]. Возвращает строку JSON для сервера (или для файла). */
export async function exportBackup(records, pass, { iter = PBKDF2_ITER } = {}) {
  if (typeof pass !== 'string' || pass.length < 8) throw new Error('Парольная фраза должна быть не короче 8 символов.');
  const salt = rand(16);
  const iv = rand(12);
  const key = await passKey(pass, salt, iter);
  const aad = enc.encode('gvm-backup-v1');
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, enc.encode(JSON.stringify(records)));
  return JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter, salt: b64u(salt), iv: b64u(iv), ct: b64u(ct) });
}
export async function importBackup(text, pass) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('Файл копии повреждён.'); }
  if (!b || b.v !== 1 || b.kdf!=='PBKDF2-SHA256' || !Number.isInteger(b.iter) || typeof b.ct !== 'string' || !(b.iter >= 100_000 && b.iter <= 5_000_000)) throw new Error('Неподдерживаемый формат копии.');
  try {
    if(unb64u(b.salt).length!==16 || unb64u(b.iv).length!==12) throw new Error('bad');
    const key = await passKey(pass, unb64u(b.salt), b.iter);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64u(b.iv), additionalData: enc.encode('gvm-backup-v1') }, key, unb64u(b.ct));
    const recs = JSON.parse(dec.decode(pt));
    if (!Array.isArray(recs)) throw new Error('bad');
    return recs;
  } catch {
    throw new Error('Неверная парольная фраза или файл повреждён.');
  }
}

// ---------- Перенос ключей на другое устройство ----------
// Тот же формат, что и у резервной копии: на старом устройстве показываем файл/QR с зашифрованной копией,
// на новом вводим парольную фразу. Сервер при этом видит только зашифрованный blob (если копия сохранена на сервере).
export const transferCode = () => {
  // 4 группы по 4 символа без похожих (0/O, 1/I) — удобно диктовать
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = rand(16);
  return [...r].map((x) => alphabet[x % alphabet.length]).join('').match(/.{4}/g).join('-');
};
