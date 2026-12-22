import { HttpError, bad, nowIso } from './util.js';
import { nextSeq } from './chat.js';

export const MID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_ENVELOPE = 24 * 1024;

/** Проверка формы конверта (содержимое — шифртекст, сервер его не читает). */
export function cleanEnvelope(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw bad('Некорректный конверт сообщения.');
  for (const k of ['e', 's', 'i', 'c', 'rk', 'sk']) {
    if (typeof e[k] !== 'string' || !e[k] || e[k].length > MAX_ENVELOPE) throw bad('Некорректный конверт сообщения.');
  }
  if (e.v !== 1) throw bad('Неподдерживаемая версия шифрования.');
  const text = JSON.stringify({ v: 1, e: e.e, s: e.s, i: e.i, c: e.c, rk: e.rk, sk: e.sk });
  if (text.length > MAX_ENVELOPE) throw bad('Сообщение слишком большое.');
  return text;
}

export const msgShape = (m) => ({
  id: m.id,
  seq: m.seq,
  senderId: m.sender_id,
  senderKeyId: m.sender_key_id,
  mid: m.client_mid,
  kind: m.kind,
  createdAt: m.created_at,
  editedAt: m.edited_at || null,
  rev: m.rev,
  deleted: !!m.deleted_at,
  envelope: m.envelope ? JSON.parse(m.envelope) : null,
});

/** Проверяет набор конвертов: получатели = все участники, ключи актуальны. */
export async function checkEnvelopes(db, me, envelopes, expectedIds) {
  if (!envelopes || typeof envelopes !== 'object' || Array.isArray(envelopes)) throw bad('Нет конвертов сообщения.');
  const given = Object.keys(envelopes).map(Number);
  if (given.length !== expectedIds.length || !expectedIds.every((id) => given.includes(id))) {
    throw new HttpError(409, 'Состав участников изменился. Повторите отправку.', undefined, 'members_changed', { members: expectedIds });
  }
  const keys = await db.all(
    `SELECT user_id, key_id FROM user_keys WHERE is_current = 1 AND user_id IN (${expectedIds.map(() => '?').join(',')})`,
    expectedIds
  );
  const keyOf = new Map(keys.map((k) => [k.user_id, k.key_id]));
  const prepared = [];
  for (const uid of expectedIds) {
    const raw = envelopes[uid];
    const text = cleanEnvelope(raw);
    const cur = keyOf.get(uid);
    if (!cur) throw new HttpError(409, 'У одного из участников ещё нет ключа шифрования.', undefined, 'no_key', { userId: uid });
    if (raw.rk !== cur) throw new HttpError(409, 'Ключ собеседника обновился. Повторите отправку.', undefined, 'key_changed', { userId: uid, keyId: cur });
    if (uid === me.id && raw.sk !== cur) throw new HttpError(409, 'Ключ отправителя не совпадает с текущим.', undefined, 'key_changed', { userId: uid, keyId: cur });
    prepared.push({ uid, text, rk: cur });
  }
  return { prepared, senderKeyId: keyOf.get(me.id) };
}

/**
 * Сохраняет сообщение (одна транзакция) и рассылает его получателям. Используется и обычной отправкой,
 * и воркером отложенных сообщений. Конверты уже проверены checkEnvelopes.
 */
export async function storeMessage({ db, hub, push }, { convId, senderId, mid, kind, prepared, senderKeyId, members }) {
  const now = nowIso();
  let msg;
  try {
    msg = await db.tx(async (t) => {
      const seq = await nextSeq(t, convId);
      const row = await t.get(
        `INSERT INTO messages (conversation_id, seq, sender_id, sender_key_id, client_mid, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        [convId, seq, senderId, senderKeyId, mid, kind, now]
      );
      for (const p of prepared) {
        await t.run('INSERT INTO message_envelopes (message_id, recipient_id, recipient_key_id, envelope) VALUES (?, ?, ?, ?)', [row.id, p.uid, p.rk, p.text]);
      }
      await t.run('UPDATE conversation_members SET last_read_seq = ?, delivered_seq = ? WHERE conversation_id = ? AND user_id = ?', [seq, seq, convId, senderId]);
      return { id: row.id, seq };
    });
  } catch (e) {
    if (/UNIQUE|duplicate key/i.test(e.message)) throw new HttpError(409, 'Сообщение с таким идентификатором уже есть.');
    throw e;
  }
  for (const p of prepared) {
    hub.emit([p.uid], {
      t: 'message', convId,
      message: msgShape({ id: msg.id, seq: msg.seq, sender_id: senderId, sender_key_id: senderKeyId, client_mid: mid, kind, created_at: now, edited_at: null, rev: 0, deleted_at: null, envelope: p.text }),
    });
  }
  // Кто не в сети — получает фоновое push-уведомление (сервер не видит текст: уходит имя отправителя и зашифрованный конверт получателя)
  if (kind === 'm') push?.notifyMessage({
    convId, senderId, mid, seq: msg.seq,
    recipients: prepared.map((p) => ({ uid: p.uid, message: msgShape({ id: msg.id, seq: msg.seq, sender_id: senderId, sender_key_id: senderKeyId, client_mid: mid, kind, created_at: now, edited_at: null, rev: 0, deleted_at: null, envelope: p.text }) })),
  });
  // Онлайн-получатели получили сообщение сразу — отмечаем «доставлено»
  for (const uid of members) if (uid !== senderId && hub.isOnline(uid)) await hub.markDelivered(convId, uid, msg.seq);
  return { id: msg.id, seq: msg.seq, createdAt: now };
}
