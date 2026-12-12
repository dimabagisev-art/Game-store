// Логика чатов без DOM: загрузка, расшифровка, события сервера, отправка, статусы.
import { S, emit } from './state.js';
import * as A from './api.js';
import { t } from './i18n.js';

// ---------- Пользователи ----------
export async function getUser(id, { fresh = false } = {}) {
  if (!fresh && S.users.has(id)) return S.users.get(id);
  try {
    const { user } = await A.get(`/users/${id}`);
    S.users.set(id, user);
    return user;
  } catch {
    return S.users.get(id) || { id, displayName: t('Неизвестный'), username: '?' };
  }
}
export const userName = (id) => (id === S.me.id ? t('Вы') : S.users.get(id)?.displayName || '…');

// ---------- Чаты ----------
export function peerOf(conv) {
  return conv.kind === 'dm' ? conv.members.find((m) => m.userId !== S.me.id)?.user || null : null;
}
export function convTitle(conv) {
  if (conv.kind === 'saved') return t('Избранное');
  if (conv.kind === 'group') return conv.title || t('Группа');
  return peerOf(conv)?.displayName || t('Чат');
}
export function convAvatar(conv) {
  if (conv.kind === 'dm') return peerOf(conv);
  return { id: `c${conv.id}`, title: convTitle(conv), avatarUrl: conv.avatarUrl };
}
function cacheUsers(conv) {
  for (const m of conv.members) if (m.user) S.users.set(m.userId, m.user);
}
export function upsertConv(conv) {
  cacheUsers(conv);
  const old = S.convs.get(conv.id);
  S.convs.set(conv.id, conv);
  return old;
}
export async function loadConversations() {
  const [a, b] = await Promise.all([A.get('/conversations'), A.get('/conversations?archived=1')]);
  S.convs.clear();
  for (const c of [...a.items, ...b.items]) upsertConv(c);
  // расшифровываем превью последних сообщений
  await Promise.all([...S.convs.values()].map((c) => decryptLast(c)));
  emit('convs');
}
export async function refreshConv(id) {
  try {
    const { conversation } = await A.get(`/conversations/${id}`);
    const prev = S.convs.get(id);
    upsertConv(conversation);
    if (conversation.last && (!prev?.lastPreview || prev.last?.id !== conversation.last.id || prev.last?.rev !== conversation.last.rev)) await decryptLast(conversation);
    else conversation.lastPreview = prev?.lastPreview;
    emit('convs');
    return conversation;
  } catch (e) {
    if (e.status === 404) { dropConv(id); return null; }
    throw e;
  }
}
export function dropConv(id) {
  S.convs.delete(id);
  S.threads.delete(id);
  if (S.activeId === id) { S.activeId = null; emit('active'); }
  emit('convs');
}
export function previewOf(payload) {
  if (!payload) return '';
  if (payload.t === 'text') return payload.body;
  if (payload.t === 'poll') return '📊 ' + String(payload.q || '');
  if (payload.t === 'file') return (/^image\//.test(payload.type) ? '🖼 ' : /^audio\//.test(payload.type) ? '🎤 ' : /^video\//.test(payload.type) ? '🎬 ' : '📎 ') + (payload.caption || payload.name || t('Файл'));
  return '';
}
async function decryptLast(conv) {
  if (!conv.last) { conv.lastPreview = ''; return; }
  const r = await S.messenger.decrypt(conv, conv.last);
  conv.lastPreview = r.ok ? previewOf(r.payload) : '🔒 ' + t('Сообщение не расшифровано');
}

// ---------- Переписка ----------
export function thread(convId) {
  let th = S.threads.get(convId);
  if (!th) S.threads.set(convId, (th = { entries: [], hasMore: true, loaded: false, loading: false }));
  return th;
}
async function toEntry(conv, msg) {
  const r = await S.messenger.decrypt(conv, msg);
  return { id: msg.id, seq: msg.seq, mid: msg.mid, kind: msg.kind, senderId: msg.senderId, createdAt: msg.createdAt, editedAt: msg.editedAt, rev: msg.rev, deleted: !!msg.deleted, ok: r.ok, error: r.error, payload: r.payload, status: 'sent' };
}
function insert(th, e) {
  const i = th.entries.findIndex((x) => x.mid === e.mid);
  if (i >= 0) { th.entries[i] = { ...th.entries[i], ...e, local: undefined }; return th.entries[i]; }
  let k = th.entries.length;
  while (k > 0 && th.entries[k - 1].seq != null && e.seq != null && th.entries[k - 1].seq > e.seq) k--;
  th.entries.splice(k, 0, e);
  return e;
}
export async function openThread(convId) {
  const th = thread(convId);
  if (th.loaded || th.loading) return th;
  th.loading = true;
  try {
    const conv = S.convs.get(convId);
    const r = await A.get(`/conversations/${convId}/messages?limit=60`);
    for (const m of r.items) insert(th, await toEntry(conv, m));
    th.hasMore = r.hasMore;
    th.loaded = true;
  } finally { th.loading = false; }
  emit('thread', convId);
  return th;
}
export async function loadOlder(convId, { all = false } = {}) {
  const th = thread(convId);
  const conv = S.convs.get(convId);
  let guard = 0;
  while (th.hasMore && !th.loading && guard++ < (all ? 60 : 1)) {
    th.loading = true;
    try {
      const first = th.entries.find((e) => e.seq != null);
      const r = await A.get(`/conversations/${convId}/messages?limit=100&before=${first?.seq ?? 2 ** 31 - 1}`);
      for (const m of r.items) insert(th, await toEntry(conv, m));
      th.hasMore = r.hasMore;
    } finally { th.loading = false; }
  }
  emit('thread', convId);
}

/** Реакции: Map(mid -> Map(emoji -> Set(userId))). Считаются по служебным сообщениям в порядке seq. */
export function reactionsOf(convId) {
  const out = new Map();
  for (const e of thread(convId).entries) {
    if (e.kind !== 'c' || !e.ok || e.payload?.op !== 'react') continue;
    const { target, emoji, on } = e.payload;
    if (typeof target !== 'string' || typeof emoji !== 'string' || emoji.length > 16) continue;
    if (!out.has(target)) out.set(target, new Map());
    const m = out.get(target);
    if (!m.has(emoji)) m.set(emoji, new Set());
    on ? m.get(emoji).add(e.senderId) : m.get(emoji).delete(e.senderId);
  }
  return out;
}

/** Голоса в опросах: Map(mid опроса -> Map(userId -> Set(индексы))). Берётся последний голос участника; индексы проверяются по числу вариантов. */
export function votesOf(convId) {
  const polls = new Map();
  for (const e of thread(convId).entries) if (e.kind === 'm' && e.ok && !e.deleted && e.payload?.t === 'poll' && Array.isArray(e.payload.options)) polls.set(e.mid, e);
  const out = new Map();
  for (const e of thread(convId).entries) {
    if (e.kind !== 'c' || !e.ok || e.payload?.op !== 'vote') continue;
    const poll = polls.get(e.payload.target);
    if (!poll || !Array.isArray(e.payload.choices)) continue;
    const n = poll.payload.options.length;
    const ch = [...new Set(e.payload.choices.filter((i) => Number.isInteger(i) && i >= 0 && i < n))];
    if (!poll.payload.multi && ch.length > 1) continue;
    if (!out.has(poll.mid)) out.set(poll.mid, new Map());
    out.get(poll.mid).set(e.senderId, new Set(ch));
  }
  return out;
}

/** Статус исходящего: sending | failed | sent | delivered | read. */
export function statusOf(conv, e) {
  if (e.status === 'sending' || e.status === 'failed') return e.status;
  const others = conv.members.filter((m) => m.userId !== S.me.id);
  if (conv.kind === 'saved' || !others.length) return 'read';
  const read = others.every((m) => m.readSeq != null && m.readSeq >= e.seq);
  if (read) return 'read';
  return others.every((m) => m.deliveredSeq >= e.seq) ? 'delivered' : 'sent';
}

// ---------- События сервера ----------
export async function onMessage(convId, msg) {
  let conv = S.convs.get(convId);
  if (!conv) conv = await refreshConv(convId);
  if (!conv) return;
  const th = thread(convId);
  const entry = await toEntry(conv, msg);
  const had = th.entries.some((x) => x.mid === entry.mid && x.status !== 'sending');
  if (th.loaded) insert(th, entry);
  if (!had && msg.kind === 'm') {
    conv.last = msg;
    conv.lastMessageAt = msg.createdAt;
    conv.lastPreview = entry.ok ? previewOf(entry.payload) : '🔒 ' + t('Сообщение не расшифровано');
    conv.lastSeq = Math.max(conv.lastSeq, msg.seq);
    if (msg.senderId !== S.me.id) conv.unread = (conv.unread || 0) + 1;
    if (msg.senderId !== S.me.id) emit('incoming', { conv, entry });
  }
  clearTyping(convId, msg.senderId);
  emit('convs'); emit('thread', convId);
}
export async function onEdited(convId, msg) {
  const conv = S.convs.get(convId);
  if (!conv) return;
  const th = thread(convId);
  const entry = await toEntry(conv, msg);
  const i = th.entries.findIndex((x) => x.mid === entry.mid);
  if (i >= 0) th.entries[i] = entry;
  if (conv.last?.id === msg.id) { conv.last = msg; conv.lastPreview = entry.ok ? previewOf(entry.payload) : conv.lastPreview; }
  emit('convs'); emit('thread', convId);
}
export function onDeleted(convId, messageId) {
  const th = S.threads.get(convId);
  const e = th?.entries.find((x) => x.id === messageId);
  if (e) { e.deleted = true; e.payload = null; e.ok = true; }
  const conv = S.convs.get(convId);
  if (conv?.last?.id === messageId) refreshConv(convId);
  emit('thread', convId);
}
export function onReceipt(ev) {
  const conv = S.convs.get(ev.convId);
  const m = conv?.members.find((x) => x.userId === ev.userId);
  if (!m) return;
  if (ev.readSeq != null && S.me.privacy?.receipts !== false) m.readSeq = Math.max(m.readSeq ?? 0, ev.readSeq);
  if (ev.deliveredSeq != null) m.deliveredSeq = Math.max(m.deliveredSeq ?? 0, ev.deliveredSeq);
  emit('thread', ev.convId); emit('convs');
}
export function setTyping(convId, userId, on) {
  let m = S.typing.get(convId);
  if (!m) S.typing.set(convId, (m = new Map()));
  clearTimeout(m.get(userId));
  if (on) m.set(userId, setTimeout(() => clearTyping(convId, userId), 5000));
  else m.delete(userId);
  emit('typing', convId);
}
function clearTyping(convId, userId) {
  const m = S.typing.get(convId);
  if (m?.has(userId)) { clearTimeout(m.get(userId)); m.delete(userId); emit('typing', convId); }
}

// ---------- Отправка ----------
function localEntry(conv, payload, mid) {
  return { id: null, seq: null, mid, kind: 'm', senderId: S.me.id, createdAt: new Date().toISOString(), rev: 0, ok: true, payload, status: 'sending', local: true };
}
async function dispatch(conv, entry, run) {
  const th = thread(conv.id);
  entry.status = 'sending';
  emit('thread', conv.id);
  try {
    const r = await run();
    entry.id = r.id; entry.seq = r.seq; entry.status = 'sent'; entry.local = false;
    if (r.createdAt) entry.createdAt = r.createdAt;
    const i = th.entries.findIndex((x) => x.mid === entry.mid);
    // пока шёл запрос, событие WS могло уже добавить сообщение — убираем дубликат
    const dups = th.entries.filter((x) => x.mid === entry.mid);
    if (dups.length > 1) th.entries = th.entries.filter((x) => x.mid !== entry.mid || x === entry);
    if (i < 0) insert(th, entry);
    th.entries.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
    if (entry.payload?.t === 'file' && !entry.payload.blob) {
      // подтягиваем настоящую (расшифрованную) запись, чтобы файл можно было открыть
      try {
        const { message } = await A.get(`/conversations/${conv.id}/by-mid/${entry.mid}`);
        const fresh = await S.messenger.decrypt(conv, message);
        if (fresh.ok) entry.payload = fresh.payload;
      } catch { /* придёт по WebSocket */ }
    }
    conv.last = { ...(conv.last || {}), id: entry.id, seq: entry.seq, senderId: S.me.id, createdAt: entry.createdAt, kind: 'm', mid: entry.mid };
    conv.lastMessageAt = entry.createdAt;
    conv.lastPreview = previewOf(entry.payload);
    conv.lastSeq = Math.max(conv.lastSeq, entry.seq);
    conv.me.lastReadSeq = Math.max(conv.me.lastReadSeq, entry.seq);
  } catch (e) {
    entry.status = 'failed';
    entry.error = e;
  }
  emit('convs'); emit('thread', conv.id);
  return entry;
}
export async function sendText(conv, body, extra = {}) {
  const th = thread(conv.id);
  const mid = S.messenger.newMid();
  const payload = { t: 'text', body, ...extra };
  const e = localEntry(conv, payload, mid);
  th.entries.push(e);
  entryRetry.set(e, async () => S.messenger.send(conv, payload, { mid, meta: await S.messenger.spamMeta(String(body)) }));
  return dispatch(conv, e, entryRetry.get(e));
}
/** Отправка готового payload (например, опроса) с локальным показом и повтором при сбое. */
export async function sendPayload(conv, payload) {
  const th = thread(conv.id);
  const mid = S.messenger.newMid();
  const e = localEntry(conv, payload, mid);
  th.entries.push(e);
  entryRetry.set(e, async () => S.messenger.send(conv, payload, { mid }));
  return dispatch(conv, e, entryRetry.get(e));
}
export async function sendFile(conv, bytes, meta, caption = '', extra = {}) {
  const th = thread(conv.id);
  const mid = S.messenger.newMid();
  const e = localEntry(conv, { t: 'file', name: meta.name, type: meta.type, size: bytes.length, caption, uploading: true }, mid);
  th.entries.push(e);
  // кэш для повторной отправки: файл уже зашифрован и загружен только после первого успешного шага
  entryRetry.set(e, async () => {
    const r = await S.messenger.sendFile(conv, bytes, meta, caption);
    return r;
  });
  return dispatch(conv, e, entryRetry.get(e));
}
const entryRetry = new WeakMap();
export function retry(conv, entry) {
  const run = entryRetry.get(entry);
  if (run) dispatch(conv, entry, run);
}
export function discard(conv, entry) {
  const th = thread(conv.id);
  th.entries = th.entries.filter((x) => x !== entry);
  emit('thread', conv.id);
}

export async function markRead(conv) {
  const upTo = conv.lastSeq;
  if (!upTo || conv.me.lastReadSeq >= upTo && !conv.unread) return;
  conv.me.lastReadSeq = upTo;
  conv.unread = 0;
  emit('convs');
  try { await A.post(`/conversations/${conv.id}/read`, { upTo }); } catch { /* не критично */ }
}
