// Разбор входящего push-уведомления на устройстве получателя. Используется service worker'ом (и автотестами).
// Сервер присылает имя отправителя и ЗАШИФРОВАННЫЙ конверт; текст расшифровывается здесь ключом из IndexedDB — сервер его не видит.
import { openEnvelope, keyIdOf } from './crypto.js';

/** Короткий текст для уведомления из расшифрованного содержимого сообщения. */
export function previewOf(p, strings = {}) {
  if (!p) return '';
  if (p.t === 'text') return String(p.body || '');
  if (p.t === 'poll') return '📊 ' + String(p.q || '');
  if (p.t === 'file') return (/^image\//.test(p.type) ? '🖼 ' : /^audio\//.test(p.type) ? '🎤 ' : /^video\//.test(p.type) ? '🎬 ' : '📎 ') + (p.caption || p.name || strings.file || 'Файл');
  return '';
}

/**
 * data — разобранный payload пуша. Возвращает { title, body, tag, url }.
 * showText=false (или любая ошибка расшифровки) — в уведомлении только «кто пишет» и общий текст.
 */
export async function openPush(data, { keystore, fetchPub, showText = false, strings = {} }) {
  const generic = strings.newMessage || 'Новое сообщение';
  const out = { title: String(data?.name || '').slice(0, 60) || 'GameVault Messenger', body: generic, tag: `c${data?.convId}`, url: data?.url || '/' };
  if (!showText || !data?.message?.envelope) return out;
  try {
    const msg = data.message;
    const key = await keystore.get(msg.envelope.rk);
    if (!key) return out;
    const pub = msg.senderId === data.to && msg.senderKeyId === key.keyId ? key.pubJwk : await fetchPub(msg.senderId, msg.senderKeyId);
    if ((await keyIdOf(pub)) !== msg.senderKeyId) return out; // ключ отправителя не совпал с заявленным — не доверяем
    const payload = await openEnvelope(key, msg.envelope, pub, { convId: data.convId, mid: msg.mid, kind: msg.kind, rev: msg.rev, senderId: msg.senderId, recipientId: data.to });
    const text = previewOf(payload, strings).trim();
    if (text) out.body = text.length > 140 ? text.slice(0, 139) + '…' : text;
  } catch { /* не вышло расшифровать на устройстве — покажем общий текст */ }
  return out;
}
