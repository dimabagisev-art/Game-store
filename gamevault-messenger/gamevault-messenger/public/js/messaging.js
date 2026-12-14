// Слой сообщений на стороне клиента: ключи собеседников (TOFU), шифрование/расшифровка, файлы, правки.
// Не зависит от DOM, поэтому покрыт автотестами в Node против настоящего сервера.
import { sealForAll, sealFor, openEnvelope, encryptFile, decryptFile, safetyNumber, keyIdOf, b64u } from './crypto.js';

export class E2eeError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const newMid = () => b64u(globalThis.crypto.getRandomValues(new Uint8Array(18)));

/**
 * api: { json(method, path, body) -> data (бросает ошибку с .status/.code/.data), upload(path, bytes) -> data, download(path) -> Uint8Array }
 * keystore: см. keystore.js. me: { id }.
 */
export function createMessenger({ api, keystore, me }) {
  const keyCache = new Map(); // `${userId}:${keyId}` -> pubJwk (для конкретного keyId ключ неизменен)
  const currentCache = new Map(); // userId -> { keyId, pubJwk, at }
  const CURRENT_TTL = 30_000;

  async function currentKeyOf(userId, { fresh = false } = {}) {
    const c = currentCache.get(userId);
    if (c && !fresh && Date.now() - c.at < CURRENT_TTL) return c;
    let r;
    try {
      r = await api.json('GET', `/keys/${userId}`);
    } catch (e) {
      if (e.status === 404) throw new E2eeError('no_key', 'У собеседника ещё нет ключа шифрования: он должен хотя бы раз открыть приложение.', { userId });
      throw e;
    }
    const entry = { keyId: r.keyId, pubJwk: r.publicJwk, at: Date.now() };
    // Ключ с сервера недоверенный: проверяем, что keyId соответствует самому ключу
    if ((await keyIdOf(entry.pubJwk)) !== entry.keyId) throw new E2eeError('bad_key', 'Сервер вернул некорректный ключ.');
    keyCache.set(`${userId}:${entry.keyId}`, entry.pubJwk);
    currentCache.set(userId, entry);
    return entry;
  }
  async function pubByKeyId(userId, keyId) {
    const k = `${userId}:${keyId}`;
    if (keyCache.has(k)) return keyCache.get(k);
    const r = await api.json('GET', `/keys/${userId}/${keyId}`);
    if ((await keyIdOf(r.publicJwk)) !== keyId) throw new E2eeError('bad_key', 'Сервер вернул некорректный ключ.');
    keyCache.set(k, r.publicJwk);
    return r.publicJwk;
  }

  /** Состояние доверия к собеседнику: unknown (не видели) | trusted (совпадает с закреплённым) | changed (ключ сменился). */
  async function trustOf(userId) {
    if (userId === me.id) return { state: 'self' };
    const pin = await keystore.pinned(userId);
    const cur = await currentKeyOf(userId, { fresh: true });
    if (!pin) return { state: 'unknown', keyId: cur.keyId, verified: false };
    if (pin.keyId === cur.keyId) return { state: 'trusted', keyId: cur.keyId, verified: !!pin.verified };
    return { state: 'changed', keyId: cur.keyId, pinnedKeyId: pin.keyId };
  }
  /** Подтвердить (закрепить) текущий ключ собеседника. verified=true — после сверки номера безопасности. */
  async function acceptKey(userId, { verified = false } = {}) {
    const cur = await currentKeyOf(userId, { fresh: true });
    await keystore.pin(userId, cur.keyId, { verified });
    return cur.keyId;
  }
  async function safety(userId) {
    const mine = await keystore.current();
    const cur = await currentKeyOf(userId, { fresh: true });
    return safetyNumber(mine.pubJwk, cur.pubJwk);
  }

  /**
   * Готовит устройство: создаёт ключ и публикует его, если нужно.
   * Возвращает 'ready' | 'restore_needed' (на сервере есть ключ, а на этом устройстве его нет — нужна копия или сброс).
   */
  async function init() {
    const local = await keystore.current();
    const server = await api.json('GET', `/keys/${me.id}`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (local && server && server.keyId === local.keyId) return 'ready';
    if (local && !server) {
      await api.json('PUT', '/keys', { publicJwk: local.pubJwk });
      return 'ready';
    }
    if (!local && !server) {
      const k = await keystore.create();
      await api.json('PUT', '/keys', { publicJwk: k.pubJwk });
      return 'ready';
    }
    // Локальный ключ есть, но на сервере другой (например, ключ заменили на другом устройстве),
    // либо ключа нет локально, а на сервере есть.
    if (local && server && (await keystore.get(server.keyId))) {
      // старый ключ из связки — делаем текущим на сервере
      const k = await keystore.get(server.keyId);
      return k ? 'ready' : 'restore_needed';
    }
    return 'restore_needed';
  }
  /** Сброс: создаёт НОВЫЙ ключ и публикует (собеседники увидят предупреждение о смене ключа; старые сообщения останутся нечитаемыми). */
  async function resetKeys() {
    const k = await keystore.create();
    await api.json('PUT', '/keys', { publicJwk: k.pubJwk });
    currentCache.delete(me.id);
    return k.keyId;
  }

  // ---------- Отправка ----------
  async function recipientsFor(conv, fresh) {
    const ids = conv.members.map((m) => m.userId);
    const out = [];
    for (const id of ids) {
      if (id === me.id) {
        const k = await keystore.current();
        out.push({ userId: id, keyId: k.keyId, pubJwk: k.pubJwk });
      } else {
        const k = await currentKeyOf(id, { fresh });
        out.push({ userId: id, keyId: k.keyId, pubJwk: k.pubJwk });
      }
    }
    return out;
  }
  async function guardTrust(conv) {
    // Отправка тому, чей ключ сменился без подтверждения, блокируется — защита от подмены ключа сервером
    for (const m of conv.members) {
      if (m.userId === me.id) continue;
      const t = await trustOf(m.userId);
      if (t.state === 'changed') throw new E2eeError('key_changed_unverified', 'Ключ шифрования собеседника изменился. Проверьте номер безопасности и подтвердите новый ключ.', { userId: m.userId });
      if (t.state === 'unknown') await keystore.pin(m.userId, t.keyId, { verified: false }); // TOFU: закрепляем при первом контакте
    }
  }

  async function post(conv, payload, kind, mid, attempt = 0, opts = {}) {
    const mine = await keystore.current();
    if (!mine) throw new E2eeError('no_local_key', 'На этом устройстве нет ключа шифрования.');
    const recipients = await recipientsFor(conv, attempt > 0);
    const envelopes = await sealForAll(mine, me.id, recipients, payload, { convId: conv.id, mid, kind, rev: 0 });
    try {
      if (opts.sendAt) return await api.json('POST', `/conversations/${conv.id}/scheduled`, { mid, envelopes, sendAt: opts.sendAt });
      return await api.json('POST', `/conversations/${conv.id}/messages`, { mid, kind, envelopes, ...(opts.meta || {}) });
    } catch (e) {
      // Состав чата или ключи поменялись, пока мы шифровали: обновляем и повторяем (идемпотентно по mid)
      if (e.status === 409 && (e.code === 'members_changed' || e.code === 'key_changed') && attempt < 2) {
        const fresh = (await api.json('GET', `/conversations/${conv.id}`)).conversation;
        Object.assign(conv, fresh);
        await guardTrust(conv);
        return post(conv, payload, kind, mid, attempt + 1, opts);
      }
      throw e;
    }
  }

  async function send(conv, payload, { kind = 'm', mid = newMid(), meta } = {}) {
    await guardTrust(conv);
    const r = await post(conv, payload, kind, mid, 0, { meta });
    return { ...r, mid };
  }
  /** Метаданные для антиспама: сервер не видит текст, поэтому получает лишь «отпечаток» (хеш с солью «отправитель + день») и признак ссылки. */
  async function spamMeta(body) {
    const lk = /(https?:\/\/|www\.|t\.me\/|\b[a-z0-9-]+\.(com|net|org|ru|ua|io|me|xyz|top|click|cc|ly)\b)/i.test(body);
    const norm = body.toLowerCase().replace(/\s+/g, ' ').trim();
    const meta = { lk };
    if (norm.length >= 12) {
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${me.id}|${new Date().toISOString().slice(0, 10)}|${norm}`));
      meta.fp = btoa(String.fromCharCode(...new Uint8Array(d).slice(0, 18))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    return meta;
  }
  const sendText = async (conv, body, extra = {}) => send(conv, { t: 'text', body: String(body), ...extra }, { meta: await spamMeta(String(body)) });
  /** Отложенное сообщение: шифруется сейчас, сервер отправит его в указанное время. */
  async function schedule(conv, body, sendAt) {
    await guardTrust(conv);
    const mid = newMid();
    const r = await post(conv, { t: 'text', body: String(body) }, 'm', mid, 0, { sendAt });
    return { ...r, mid };
  }
  /** Расшифровывает собственный конверт запланированного сообщения (для списка). */
  async function openScheduled(convId, item) {
    try {
      const key = await keystore.get(item.envelope.rk);
      if (!key) return null;
      const pub = await pubByKeyId(me.id, item.envelope.sk);
      return await openEnvelope(key, item.envelope, pub, { convId, mid: item.mid, kind: 'm', rev: 0, senderId: me.id, recipientId: me.id });
    } catch { return null; }
  }

  /** Реакция/служебное: kind 'c' — не показывается как сообщение. */
  const sendControl = (conv, op) => send(conv, { t: 'ctl', ...op }, { kind: 'c' });

  async function sendFile(conv, bytes, meta, caption = '') {
    await guardTrust(conv);
    const f = await encryptFile(bytes);
    const up = await api.upload(`/conversations/${conv.id}/files`, f.data);
    return send(conv, { t: 'file', blob: up.id, key: f.key, iv: f.iv, name: meta.name, type: meta.type, size: bytes.length, caption, w: meta.w, h: meta.h, dur: meta.dur });
  }
  async function openFile(payload) {
    const data = await api.download(`/files/${payload.blob}`);
    return decryptFile(data, payload.key, payload.iv);
  }

  /** Правка собственного сообщения: новая ревизия, заново шифруем для всех. */
  async function edit(conv, message, payload, attempt = 0) {
    const mine = await keystore.current();
    const rev = message.rev + 1;
    const recipients = await recipientsFor(conv, attempt > 0);
    const envelopes = await sealForAll(mine, me.id, recipients, payload, { convId: conv.id, mid: message.mid, kind: message.kind, rev });
    try {
      return await api.json('PUT', `/conversations/${conv.id}/messages/${message.id}`, { rev, envelopes });
    } catch (e) {
      if (e.status === 409 && e.code === 'members_changed' && attempt < 2) {
        // у сообщения конверты были не у всех текущих участников — шифруем ровно для тех, кого просит сервер
        const want = new Set(e.data?.members || []);
        const sub = { ...conv, members: conv.members.filter((m) => want.has(m.userId)) };
        const recips = await recipientsFor(sub, true);
        const env2 = await sealForAll(mine, me.id, recips, payload, { convId: conv.id, mid: message.mid, kind: message.kind, rev });
        return api.json('PUT', `/conversations/${conv.id}/messages/${message.id}`, { rev, envelopes: env2 });
      }
      throw e;
    }
  }

  // ---------- Расшифровка ----------
  /** Возвращает { ok, payload } или { ok:false, error }. Никогда не бросает — сломанное сообщение не должно ломать чат. */
  async function decrypt(conv, msg) {
    if (msg.deleted) return { ok: true, deleted: true };
    if (!msg.envelope) return { ok: false, error: 'no_envelope' };
    try {
      const key = await keystore.get(msg.envelope.rk);
      if (!key) return { ok: false, error: 'no_key_for_envelope' };
      const senderPub = msg.senderId === me.id && msg.senderKeyId === key.keyId ? key.pubJwk : await pubByKeyId(msg.senderId, msg.senderKeyId);
      const payload = await openEnvelope(key, msg.envelope, senderPub, {
        convId: conv.id, mid: msg.mid, kind: msg.kind, rev: msg.rev, senderId: msg.senderId, recipientId: me.id,
      });
      return { ok: true, payload };
    } catch (e) {
      return { ok: false, error: 'decrypt_failed' };
    }
  }

  // ---------- Сигнализация звонков (одноразовые зашифрованные сообщения без хранения на сервере) ----------
  async function sealSignal(conv, toUserId, payload) {
    const mine = await keystore.current();
    const to = await currentKeyOf(toUserId, { fresh: true });
    const t = await trustOf(toUserId);
    if (t.state === 'changed') throw new E2eeError('key_changed_unverified', 'Ключ собеседника изменился. Подтвердите его перед звонком.', { userId: toUserId });
    const mid = newMid();
    const env = await sealFor(mine, { keyId: to.keyId, pubJwk: to.pubJwk }, payload, { convId: conv.id, mid, kind: 's', rev: 0, senderId: me.id, recipientId: toUserId });
    return { mid, env };
  }
  async function openSignal(convId, fromUserId, mid, env) {
    try {
      const key = await keystore.get(env.rk);
      if (!key) return null;
      const pub = await pubByKeyId(fromUserId, env.sk);
      return await openEnvelope(key, env, pub, { convId, mid, kind: 's', rev: 0, senderId: fromUserId, recipientId: me.id });
    } catch { return null; }
  }

  return { init, resetKeys, sealSignal, openSignal, send, sendText, spamMeta, schedule, openScheduled, sendControl, sendFile, openFile, edit, decrypt, trustOf, acceptKey, safety, currentKeyOf, newMid };
}
