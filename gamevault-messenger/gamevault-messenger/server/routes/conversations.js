import crypto from 'node:crypto';
import express, { Router } from 'express';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';
import { PUBLIC_COLS, publicShape, viewerContext, assertCanMessage } from '../users.js';
import { dmKey, getMember, memberIds, nextSeq, removeMember } from '../chat.js';

const MID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_ENVELOPE = 24 * 1024;
const MAX_MEMBERS = 200;
const isAdminRole = (r) => r === 'owner' || r === 'admin';

function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** Проверка формы конверта (содержимое — шифртекст, сервер его не читает). */
function cleanEnvelope(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw bad('Некорректный конверт сообщения.');
  for (const k of ['e', 's', 'i', 'c', 'rk', 'sk']) {
    if (typeof e[k] !== 'string' || !e[k] || e[k].length > MAX_ENVELOPE) throw bad('Некорректный конверт сообщения.');
  }
  if (e.v !== 1) throw bad('Неподдерживаемая версия шифрования.');
  const text = JSON.stringify({ v: 1, e: e.e, s: e.s, i: e.i, c: e.c, rk: e.rk, sk: e.sk });
  if (text.length > MAX_ENVELOPE) throw bad('Сообщение слишком большое.');
  return text;
}

export function conversationRoutes(ctx) {
  const { db, cfg, hub, audit } = ctx;
  const r = Router();
  const sendLimit = limiter(cfg.limits.send, 'Вы отправляете сообщения слишком часто. Подождите немного.');
  const uploadLimit = limiter(cfg.limits.upload, 'Слишком много загрузок. Попробуйте позже.');
  const imageBody = express.raw({ type: () => true, limit: `${cfg.maxAvatarKb + 10}kb` });
  const fileBody = express.raw({ type: () => true, limit: `${cfg.maxUploadMb}mb` });

  r.use(requireAuth);

  // ---------- Представления ----------
  const msgShape = (m) => ({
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

  async function views(me, rows) {
    if (!rows.length) return [];
    const ids = rows.map((x) => x.id);
    const ph = ids.map(() => '?').join(',');
    const mem = await db.all(
      `SELECT conversation_id, user_id, role, last_read_seq, delivered_seq FROM conversation_members WHERE conversation_id IN (${ph}) ORDER BY joined_at, user_id`,
      ids
    );
    const uids = [...new Set(mem.map((m) => m.user_id))];
    const users = await db.all(`SELECT ${PUBLIC_COLS}, u.privacy_receipts FROM users u WHERE u.id IN (${uids.map(() => '?').join(',')})`, uids);
    const byId = new Map(users.map((u) => [u.id, u]));
    const vc = await viewerContext(db, me.id, hub);
    const unread = await db.all(
      `SELECT g.conversation_id AS cid, CAST(COUNT(*) AS INTEGER) AS n
         FROM messages g JOIN conversation_members m ON m.conversation_id = g.conversation_id AND m.user_id = ?
        WHERE g.conversation_id IN (${ph}) AND g.seq > m.last_read_seq AND g.kind = 'm' AND g.deleted_at IS NULL
          AND COALESCE(g.sender_id, 0) != ?
          AND EXISTS (SELECT 1 FROM message_envelopes e WHERE e.message_id = g.id AND e.recipient_id = ?)
        GROUP BY g.conversation_id`,
      [me.id, ...ids, me.id, me.id]
    );
    const unreadMap = new Map(unread.map((u) => [u.cid, u.n]));
    const out = [];
    for (const c of rows) {
      const last = await db.get(
        `SELECT g.id, g.seq, g.sender_id, g.sender_key_id, g.client_mid, g.kind, g.created_at, g.edited_at, g.rev, g.deleted_at, e.envelope
           FROM messages g JOIN message_envelopes e ON e.message_id = g.id AND e.recipient_id = ?
          WHERE g.conversation_id = ? AND g.kind = 'm' AND g.deleted_at IS NULL ORDER BY g.seq DESC LIMIT 1`,
        [me.id, c.id]
      );
      const members = mem
        .filter((m) => m.conversation_id === c.id)
        .map((m) => {
          const u = byId.get(m.user_id);
          // Статусы «прочитано» видны только если включено у обеих сторон
          const showRead = !!u?.privacy_receipts && !!me.privacy_receipts;
          return {
            user: u ? publicShape(u, vc) : null,
            userId: m.user_id,
            role: m.role,
            readSeq: showRead || m.user_id === me.id ? m.last_read_seq : null,
            deliveredSeq: m.delivered_seq,
          };
        });
      out.push({
        id: c.id,
        kind: c.kind,
        title: c.title,
        avatarUrl: c.avatar_version ? `/api/conversations/${c.id}/avatar?v=${c.avatar_version}` : null,
        createdBy: c.created_by,
        createdAt: c.created_at,
        lastSeq: c.last_seq,
        lastMessageAt: c.last_message_at,
        permSend: c.perm_send,
        permInvite: c.perm_invite,
        me: { role: c.role, lastReadSeq: c.last_read_seq, deliveredSeq: c.delivered_seq, archived: !!c.archived, muted: !!c.muted },
        unread: unreadMap.get(c.id) || 0,
        members,
        last: last ? msgShape(last) : null,
      });
    }
    return out;
  }

  const CONV_SELECT = `SELECT c.id, c.kind, c.title, c.avatar_version, c.created_by, c.created_at, c.last_seq, c.last_message_at, c.perm_send, c.perm_invite,
                              m.role, m.last_read_seq, m.delivered_seq, m.archived, m.muted
                         FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id`;

  async function viewOne(me, convId) {
    const row = await db.get(`${CONV_SELECT} WHERE m.user_id = ? AND c.id = ?`, [me.id, convId]);
    if (!row) throw new HttpError(404, 'Чат не найден.');
    return (await views(me, [row]))[0];
  }

  /** Загружает чат и проверяет, что пользователь — его участник. */
  async function mustBeMember(req) {
    const id = parseInt(req.params.id, 10);
    const conv = Number.isInteger(id) ? await db.get('SELECT * FROM conversations WHERE id = ?', [id]) : null;
    const member = conv ? await getMember(db, id, req.user.id) : null;
    if (!conv || !member) throw new HttpError(404, 'Чат не найден.');
    return { conv, member };
  }

  const requireGroupAdmin = (conv, member) => {
    if (conv.kind !== 'group') throw bad('Это действие доступно только в группах.');
    if (!isAdminRole(member.role)) throw new HttpError(403, 'Нужны права администратора группы.');
  };

  // ---------- Список и создание ----------
  r.get(
    '/conversations',
    ah(async (req, res) => {
      const archived = req.query.archived === '1' ? 1 : 0;
      const rows = await db.all(
        `${CONV_SELECT} WHERE m.user_id = ? AND m.archived = ? ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 300`,
        [req.user.id, archived]
      );
      res.json({ items: await views(req.user, rows) });
    })
  );

  r.post(
    '/conversations/dm',
    ah(async (req, res) => {
      const peer = v.int(req.body?.userId, 'Пользователь', { min: 1, max: 2 ** 31 - 1, field: 'userId' });
      if (peer === req.user.id) throw bad('Для заметок себе используйте «Избранное».');
      await assertCanMessage(db, req.user.id, peer);
      const key = dmKey(req.user.id, peer);
      let conv = await db.get('SELECT id FROM conversations WHERE dm_key = ?', [key]);
      let created = false;
      if (!conv) {
        const now = nowIso();
        try {
          conv = await db.tx(async (t) => {
            const row = await t.get(`INSERT INTO conversations (kind, dm_key, created_by, created_at) VALUES ('dm', ?, ?, ?) RETURNING id`, [key, req.user.id, now]);
            await t.run(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`, [row.id, req.user.id, now]);
            await t.run(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`, [row.id, peer, now]);
            return row;
          });
          created = true;
        } catch {
          conv = await db.get('SELECT id FROM conversations WHERE dm_key = ?', [key]); // гонка: чат уже создан параллельным запросом
          if (!conv) throw new HttpError(500, 'Не удалось создать чат.');
        }
      }
      if (created) hub.emit([peer], { t: 'conv', id: conv.id });
      res.status(created ? 201 : 200).json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  r.post(
    '/conversations/saved',
    ah(async (req, res) => {
      const key = `saved:${req.user.id}`;
      let conv = await db.get('SELECT id FROM conversations WHERE dm_key = ?', [key]);
      if (!conv) {
        const now = nowIso();
        try {
          conv = await db.tx(async (t) => {
            const row = await t.get(`INSERT INTO conversations (kind, dm_key, title, created_by, created_at) VALUES ('saved', ?, 'Избранное', ?, ?) RETURNING id`, [key, req.user.id, now]);
            await t.run(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`, [row.id, req.user.id, now]);
            return row;
          });
        } catch {
          conv = await db.get('SELECT id FROM conversations WHERE dm_key = ?', [key]);
        }
      }
      res.json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  async function checkCandidates(me, ids, existing = []) {
    const out = [];
    for (const id of ids) {
      if (id === me.id || existing.includes(id)) continue;
      try {
        await assertCanMessage(db, me.id, id);
      } catch (e) {
        const u = await db.get('SELECT username FROM users WHERE id = ?', [id]);
        throw new HttpError(e.status || 403, `Нельзя добавить ${u ? '@' + u.username : 'пользователя'}: ${e.message}`);
      }
      out.push(id);
    }
    return out;
  }

  const idList = (arr, label) => {
    if (!Array.isArray(arr) || arr.length > MAX_MEMBERS) throw bad(`${label}: некорректный список.`);
    return [...new Set(arr.map((x) => v.int(x, label, { min: 1, max: 2 ** 31 - 1 })))];
  };

  r.post(
    '/conversations/group',
    ah(async (req, res) => {
      const title = v.line(req.body?.title, 'Название группы', { min: 1, max: 60, field: 'title' });
      const ids = await checkCandidates(req.user, idList(req.body?.memberIds, 'Участники'));
      if (!ids.length) throw bad('Добавьте хотя бы одного участника.', 'memberIds');
      if (ids.length + 1 > MAX_MEMBERS) throw bad(`В группе может быть не больше ${MAX_MEMBERS} участников.`);
      const now = nowIso();
      const convId = await db.tx(async (t) => {
        const row = await t.get(`INSERT INTO conversations (kind, title, created_by, created_at) VALUES ('group', ?, ?, ?) RETURNING id`, [title, req.user.id, now]);
        await t.run(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`, [row.id, req.user.id, now]);
        for (const id of ids) await t.run(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`, [row.id, id, now]);
        return row.id;
      });
      await audit({ actor: req.user.id, event: 'group_created', target: convId, ip: req.ip });
      hub.emit(ids, { t: 'invited', convId, by: req.user.id });
      res.status(201).json({ conversation: await viewOne(req.user, convId) });
    })
  );

  r.get(
    '/conversations/:id',
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      const view = await viewOne(req.user, conv.id);
      const pins = await db.all(
        `SELECT g.id, g.seq, g.sender_id, g.sender_key_id, g.client_mid, g.kind, g.created_at, g.edited_at, g.rev, g.deleted_at, e.envelope
           FROM conversation_pins p JOIN messages g ON g.id = p.message_id
           JOIN message_envelopes e ON e.message_id = g.id AND e.recipient_id = ?
          WHERE p.conversation_id = ? AND g.deleted_at IS NULL ORDER BY p.created_at DESC LIMIT 50`,
        [req.user.id, conv.id]
      );
      res.json({ conversation: view, pins: pins.map(msgShape) });
    })
  );

  // ---------- Настройки группы ----------
  r.patch(
    '/conversations/:id',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      requireGroupAdmin(conv, member);
      const b = req.body || {};
      const title = b.title !== undefined ? v.line(b.title, 'Название группы', { min: 1, max: 60, field: 'title' }) : conv.title;
      const permSend = b.permSend !== undefined ? v.oneOf(b.permSend, 'Права', ['all', 'admins'], { field: 'permSend' }) : conv.perm_send;
      const permInvite = b.permInvite !== undefined ? v.oneOf(b.permInvite, 'Права', ['all', 'admins'], { field: 'permInvite' }) : conv.perm_invite;
      await db.run('UPDATE conversations SET title = ?, perm_send = ?, perm_invite = ? WHERE id = ?', [title, permSend, permInvite, conv.id]);
      hub.emit(await memberIds(db, conv.id), { t: 'conv', id: conv.id });
      res.json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  r.put(
    '/conversations/:id/avatar',
    imageBody,
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      requireGroupAdmin(conv, member);
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Выберите изображение.');
      if (buf.length > cfg.maxAvatarKb * 1024) throw bad(`Изображение слишком большое (максимум ${cfg.maxAvatarKb} КБ).`);
      const type = sniffImage(buf);
      if (!type) throw bad('Допустимы только изображения JPEG, PNG и WebP.');
      await db.run('UPDATE conversations SET avatar = ?, avatar_type = ?, avatar_version = avatar_version + 1 WHERE id = ?', [buf, type, conv.id]);
      hub.emit(await memberIds(db, conv.id), { t: 'conv', id: conv.id });
      res.json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  r.delete(
    '/conversations/:id/avatar',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      requireGroupAdmin(conv, member);
      await db.run('UPDATE conversations SET avatar = NULL, avatar_type = NULL, avatar_version = 0 WHERE id = ?', [conv.id]);
      hub.emit(await memberIds(db, conv.id), { t: 'conv', id: conv.id });
      res.json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  r.get(
    '/conversations/:id/avatar',
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      const row = await db.get('SELECT avatar, avatar_type FROM conversations WHERE id = ?', [conv.id]);
      if (!row?.avatar) throw new HttpError(404, 'Нет аватара.');
      res.set({ 'Content-Type': row.avatar_type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': "default-src 'none'; sandbox" });
      res.end(Buffer.from(row.avatar));
    })
  );

  r.patch(
    '/conversations/:id/me',
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      const b = req.body || {};
      if (b.archived !== undefined) await db.run('UPDATE conversation_members SET archived = ? WHERE conversation_id = ? AND user_id = ?', [b.archived ? 1 : 0, conv.id, req.user.id]);
      if (b.muted !== undefined) await db.run('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?', [b.muted ? 1 : 0, conv.id, req.user.id]);
      res.json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  // ---------- Участники ----------
  r.post(
    '/conversations/:id/members',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      if (conv.kind !== 'group') throw bad('Участников можно добавлять только в группы.');
      if (conv.perm_invite === 'admins' && !isAdminRole(member.role)) throw new HttpError(403, 'Приглашать участников могут только администраторы.');
      const existing = await memberIds(db, conv.id);
      const ids = await checkCandidates(req.user, idList(req.body?.userIds, 'Участники'), existing);
      if (!ids.length) throw bad('Нет новых участников для добавления.');
      if (existing.length + ids.length > MAX_MEMBERS) throw bad(`В группе может быть не больше ${MAX_MEMBERS} участников.`);
      const now = nowIso();
      await db.tx(async (t) => {
        for (const id of ids) await t.run(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_seq, delivered_seq) VALUES (?, ?, 'member', ?, ?, ?)`, [conv.id, id, now, conv.last_seq, conv.last_seq]);
      });
      hub.emit(existing, { t: 'conv', id: conv.id });
      hub.emit(ids, { t: 'invited', convId: conv.id, by: req.user.id });
      res.status(201).json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  r.delete(
    '/conversations/:id/members/:userId',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      requireGroupAdmin(conv, member);
      const uid = parseInt(req.params.userId, 10);
      const target = Number.isInteger(uid) ? await getMember(db, conv.id, uid) : null;
      if (!target) throw new HttpError(404, 'Участник не найден.');
      if (uid === req.user.id) throw bad('Чтобы выйти из группы, используйте «Выйти».');
      if (target.role === 'owner') throw new HttpError(403, 'Нельзя удалить владельца группы.');
      if (target.role === 'admin' && member.role !== 'owner') throw new HttpError(403, 'Администратора может удалить только владелец.');
      const rest = await db.tx((t) => removeMember(t, conv.id, uid));
      hub.emit(rest, { t: 'conv', id: conv.id });
      hub.emit([uid], { t: 'removed', convId: conv.id });
      res.json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  r.patch(
    '/conversations/:id/members/:userId',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      if (conv.kind !== 'group') throw bad('Это действие доступно только в группах.');
      if (member.role !== 'owner') throw new HttpError(403, 'Роли может менять только владелец группы.');
      const uid = parseInt(req.params.userId, 10);
      const target = Number.isInteger(uid) ? await getMember(db, conv.id, uid) : null;
      if (!target || uid === req.user.id) throw new HttpError(404, 'Участник не найден.');
      const role = v.oneOf(req.body?.role, 'Роль', ['member', 'admin', 'owner'], { field: 'role' });
      await db.tx(async (t) => {
        await t.run('UPDATE conversation_members SET role = ? WHERE conversation_id = ? AND user_id = ?', [role, conv.id, uid]);
        if (role === 'owner') await t.run(`UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?`, [conv.id, req.user.id]);
      });
      hub.emit(await memberIds(db, conv.id), { t: 'conv', id: conv.id });
      res.json({ conversation: await viewOne(req.user, conv.id) });
    })
  );

  r.post(
    '/conversations/:id/leave',
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      if (conv.kind !== 'group') throw bad('Выйти можно только из группы.');
      const rest = await db.tx((t) => removeMember(t, conv.id, req.user.id));
      hub.emit(rest, { t: 'conv', id: conv.id });
      hub.emit([req.user.id], { t: 'removed', convId: conv.id });
      res.json({ ok: true });
    })
  );

  // ---------- Сообщения ----------
  const MSG_COLS = `g.id, g.seq, g.sender_id, g.sender_key_id, g.client_mid, g.kind, g.created_at, g.edited_at, g.rev, g.deleted_at, e.envelope`;
  // Видны сообщения, для которых есть конверт для меня, и «следы» удалённых для всех
  const MSG_FROM = `FROM messages g LEFT JOIN message_envelopes e ON e.message_id = g.id AND e.recipient_id = ?`;
  const MSG_VISIBLE = `(e.recipient_id IS NOT NULL OR g.deleted_at IS NOT NULL)`;

  r.get(
    '/conversations/:id/messages',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 50));
      const before = parseInt(req.query.before, 10);
      const after = parseInt(req.query.after, 10);
      // Следы удалённых до моего вступления не показываем: они мне не принадлежат
      const where = [`g.conversation_id = ?`, MSG_VISIBLE];
      const params = [req.user.id, conv.id];
      let order = 'DESC';
      if (Number.isInteger(before)) { where.push('g.seq < ?'); params.push(before); }
      if (Number.isInteger(after)) { where.push('g.seq > ?'); params.push(after); order = 'ASC'; }
      const rows = await db.all(
        `SELECT ${MSG_COLS} ${MSG_FROM} WHERE ${where.join(' AND ')} ORDER BY g.seq ${order} LIMIT ?`,
        [...params, limit + 1]
      );
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      if (order === 'DESC') page.reverse();
      // Сообщения получены — значит, доставлены
      if (page.length) await hub.markDelivered(conv.id, req.user.id, Math.max(member.delivered_seq, page[page.length - 1].seq));
      res.json({ items: page.map(msgShape), hasMore });
    })
  );

  r.get(
    '/conversations/:id/by-mid/:mid',
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      const row = await db.get(`SELECT ${MSG_COLS} ${MSG_FROM} WHERE g.conversation_id = ? AND g.client_mid = ? AND ${MSG_VISIBLE}`, [req.user.id, conv.id, String(req.params.mid).slice(0, 80)]);
      if (!row) throw new HttpError(404, 'Сообщение не найдено.');
      res.json({ message: msgShape(row) });
    })
  );

  /** Проверяет набор конвертов: получатели = все участники, ключи актуальны. */
  async function checkEnvelopes(me, convId, envelopes, expectedIds) {
    if (!envelopes || typeof envelopes !== 'object' || Array.isArray(envelopes)) throw bad('Нет конвертов сообщения.');
    const given = Object.keys(envelopes).map(Number);
    if (given.length !== expectedIds.length || !expectedIds.every((id) => given.includes(id))) {
      const e = new HttpError(409, 'Состав участников изменился. Повторите отправку.');
      e.code = 'members_changed';
      e.extra = { members: expectedIds };
      throw e;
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
      if (!cur) {
        const e = new HttpError(409, 'У одного из участников ещё нет ключа шифрования.');
        e.code = 'no_key';
        e.extra = { userId: uid };
        throw e;
      }
      if (raw.rk !== cur) {
        const e = new HttpError(409, 'Ключ собеседника обновился. Повторите отправку.');
        e.code = 'key_changed';
        e.extra = { userId: uid, keyId: cur };
        throw e;
      }
      if (uid === me.id && raw.sk !== cur) {
        const e = new HttpError(409, 'Ключ отправителя не совпадает с текущим.');
        e.code = 'key_changed';
        e.extra = { userId: uid, keyId: cur };
        throw e;
      }
      prepared.push({ uid, text, rk: cur });
    }
    return { prepared, senderKeyId: keyOf.get(me.id) };
  }

  r.post(
    '/conversations/:id/messages',
    sendLimit,
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      const b = req.body || {};
      if (typeof b.mid !== 'string' || !MID_RE.test(b.mid)) throw bad('Некорректный идентификатор сообщения.');
      const kind = v.oneOf(b.kind || 'm', 'Тип', ['m', 'c'], { field: 'kind' });
      if (kind === 'm' && conv.kind === 'group' && conv.perm_send === 'admins' && !isAdminRole(member.role)) {
        throw new HttpError(403, 'В этой группе писать могут только администраторы.');
      }
      const members = await memberIds(db, conv.id);
      if (conv.kind === 'dm') {
        const peer = members.find((id) => id !== req.user.id);
        if (peer) await assertCanMessage(db, req.user.id, peer);
      }

      // Повторная отправка того же сообщения (после обрыва связи) не создаёт дубликат
      const dup = await db.get('SELECT id, seq, created_at FROM messages WHERE conversation_id = ? AND client_mid = ? AND sender_id = ?', [conv.id, b.mid, req.user.id]);
      if (dup) return res.json({ id: dup.id, seq: dup.seq, createdAt: dup.created_at, duplicate: true });

      const { prepared, senderKeyId } = await checkEnvelopes(req.user, conv.id, b.envelopes, members);
      const now = nowIso();
      let msg;
      try {
        msg = await db.tx(async (t) => {
          const seq = await nextSeq(t, conv.id);
          const row = await t.get(
            `INSERT INTO messages (conversation_id, seq, sender_id, sender_key_id, client_mid, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
            [conv.id, seq, req.user.id, senderKeyId, b.mid, kind, now]
          );
          for (const p of prepared) {
            await t.run('INSERT INTO message_envelopes (message_id, recipient_id, recipient_key_id, envelope) VALUES (?, ?, ?, ?)', [row.id, p.uid, p.rk, p.text]);
          }
          await t.run('UPDATE conversation_members SET last_read_seq = ?, delivered_seq = ? WHERE conversation_id = ? AND user_id = ?', [seq, seq, conv.id, req.user.id]);
          return { id: row.id, seq };
        });
      } catch (e) {
        if (/UNIQUE|duplicate key/i.test(e.message)) throw new HttpError(409, 'Сообщение с таким идентификатором уже есть.');
        throw e;
      }

      for (const p of prepared) {
        hub.emit([p.uid], {
          t: 'message',
          convId: conv.id,
          message: msgShape({ id: msg.id, seq: msg.seq, sender_id: req.user.id, sender_key_id: senderKeyId, client_mid: b.mid, kind, created_at: now, edited_at: null, rev: 0, deleted_at: null, envelope: p.text }),
        });
      }
      // Онлайн-получатели получили сообщение сразу — отмечаем «доставлено»
      for (const uid of members) if (uid !== req.user.id && hub.isOnline(uid)) await hub.markDelivered(conv.id, uid, msg.seq);
      res.status(201).json({ id: msg.id, seq: msg.seq, createdAt: now });
    })
  );

  /** Правка: заменяем конверты у всех получателей (может только автор). */
  r.put(
    '/conversations/:id/messages/:messageId',
    sendLimit,
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      const mid = parseInt(req.params.messageId, 10);
      const m = Number.isInteger(mid) ? await db.get('SELECT * FROM messages WHERE id = ? AND conversation_id = ?', [mid, conv.id]) : null;
      if (!m || m.deleted_at) throw new HttpError(404, 'Сообщение не найдено.');
      if (m.sender_id !== req.user.id || m.kind !== 'm') throw new HttpError(403, 'Редактировать можно только свои сообщения.');
      const rev = v.int(req.body?.rev, 'Ревизия', { min: m.rev + 1, max: m.rev + 1000, field: 'rev' });
      const members = await memberIds(db, conv.id);
      const had = (await db.all('SELECT recipient_id FROM message_envelopes WHERE message_id = ?', [m.id])).map((x) => x.recipient_id);
      const expected = members.filter((id) => had.includes(id));
      const { prepared, senderKeyId } = await checkEnvelopes(req.user, conv.id, req.body?.envelopes, expected);
      const now = nowIso();
      await db.tx(async (t) => {
        for (const p of prepared) await t.run('UPDATE message_envelopes SET envelope = ?, recipient_key_id = ? WHERE message_id = ? AND recipient_id = ?', [p.text, p.rk, m.id, p.uid]);
        await t.run('UPDATE messages SET rev = ?, edited_at = ?, sender_key_id = ? WHERE id = ?', [rev, now, senderKeyId, m.id]);
      });
      for (const p of prepared) {
        hub.emit([p.uid], {
          t: 'edited',
          convId: conv.id,
          message: msgShape({ id: m.id, seq: m.seq, sender_id: m.sender_id, sender_key_id: senderKeyId, client_mid: m.client_mid, kind: m.kind, created_at: m.created_at, edited_at: now, rev, deleted_at: null, envelope: p.text }),
        });
      }
      res.json({ ok: true, editedAt: now, rev });
    })
  );

  r.delete(
    '/conversations/:id/messages/:messageId',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      const mid = parseInt(req.params.messageId, 10);
      const m = Number.isInteger(mid) ? await db.get('SELECT * FROM messages WHERE id = ? AND conversation_id = ?', [mid, conv.id]) : null;
      if (!m) throw new HttpError(404, 'Сообщение не найдено.');
      const scope = req.query.scope === 'me' ? 'me' : 'all';
      if (scope === 'me') {
        await db.run('DELETE FROM message_envelopes WHERE message_id = ? AND recipient_id = ?', [m.id, req.user.id]);
        return res.json({ ok: true });
      }
      const mine = m.sender_id === req.user.id;
      const moderator = conv.kind === 'group' && isAdminRole(member.role);
      if (!mine && !moderator) throw new HttpError(403, 'Удалить для всех можно только своё сообщение.');
      await db.tx(async (t) => {
        await t.run('UPDATE messages SET deleted_at = ? WHERE id = ?', [nowIso(), m.id]);
        await t.run('DELETE FROM message_envelopes WHERE message_id = ?', [m.id]);
        await t.run('DELETE FROM conversation_pins WHERE message_id = ?', [m.id]);
      });
      hub.emit(await memberIds(db, conv.id), { t: 'deleted', convId: conv.id, messageId: m.id, mid: m.client_mid });
      res.json({ ok: true });
    })
  );

  // ---------- Прочтение ----------
  r.post(
    '/conversations/:id/read',
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      const upTo = Math.min(conv.last_seq, v.int(req.body?.upTo, 'Номер', { min: 0, max: 2 ** 31 - 1, field: 'upTo' }));
      const { changes } = await db.run(
        'UPDATE conversation_members SET last_read_seq = ?, delivered_seq = CASE WHEN delivered_seq < ? THEN ? ELSE delivered_seq END WHERE conversation_id = ? AND user_id = ? AND last_read_seq < ?',
        [upTo, upTo, upTo, conv.id, req.user.id, upTo]
      );
      if (changes) {
        const members = await memberIds(db, conv.id);
        hub.emit([req.user.id], { t: 'read', convId: conv.id, readSeq: upTo }); // синхронизация между моими устройствами
        if (req.user.privacy_receipts) {
          hub.emit(members.filter((id) => id !== req.user.id), { t: 'receipt', convId: conv.id, userId: req.user.id, readSeq: upTo, deliveredSeq: upTo });
        }
      }
      res.json({ ok: true });
    })
  );

  // ---------- Закрепы ----------
  r.post(
    '/conversations/:id/pins',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      if (conv.kind === 'group' && !isAdminRole(member.role)) throw new HttpError(403, 'Закреплять сообщения могут администраторы группы.');
      const mid = v.int(req.body?.messageId, 'Сообщение', { min: 1, max: 2 ** 31 - 1, field: 'messageId' });
      const m = await db.get('SELECT id, kind FROM messages WHERE id = ? AND conversation_id = ? AND deleted_at IS NULL', [mid, conv.id]);
      if (!m || m.kind !== 'm') throw new HttpError(404, 'Сообщение не найдено.');
      await db.run('INSERT INTO conversation_pins (conversation_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [conv.id, mid, req.user.id, nowIso()]);
      hub.emit(await memberIds(db, conv.id), { t: 'pins', convId: conv.id });
      res.status(201).json({ ok: true });
    })
  );

  r.delete(
    '/conversations/:id/pins/:messageId',
    ah(async (req, res) => {
      const { conv, member } = await mustBeMember(req);
      if (conv.kind === 'group' && !isAdminRole(member.role)) throw new HttpError(403, 'Откреплять сообщения могут администраторы группы.');
      await db.run('DELETE FROM conversation_pins WHERE conversation_id = ? AND message_id = ?', [conv.id, parseInt(req.params.messageId, 10) || 0]);
      hub.emit(await memberIds(db, conv.id), { t: 'pins', convId: conv.id });
      res.json({ ok: true });
    })
  );

  // ---------- Файлы (шифруются на устройстве; ключ — внутри E2EE-сообщения) ----------
  r.post(
    '/conversations/:id/files',
    uploadLimit,
    fileBody,
    ah(async (req, res) => {
      const { conv } = await mustBeMember(req);
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length < 17) throw bad('Файл пуст.');
      if (buf.length > cfg.maxUploadMb * 1024 * 1024) throw new HttpError(413, `Файл слишком большой (максимум ${cfg.maxUploadMb} МБ).`);
      const used = await db.get('SELECT COALESCE(SUM(size), 0) AS n FROM blobs WHERE owner_id = ?', [req.user.id]);
      if (Number(used.n) + buf.length > cfg.userQuotaMb * 1024 * 1024) throw new HttpError(413, `Превышена квота хранилища (${cfg.userQuotaMb} МБ). Удалите старые файлы.`);
      const id = crypto.randomBytes(18).toString('base64url');
      await db.run('INSERT INTO blobs (id, owner_id, conversation_id, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, req.user.id, conv.id, buf.length, buf, nowIso()]);
      res.status(201).json({ id, size: buf.length });
    })
  );

  r.get(
    '/files/:id',
    ah(async (req, res) => {
      const b = await db.get('SELECT b.data, b.size, b.conversation_id FROM blobs b WHERE b.id = ?', [String(req.params.id).slice(0, 40)]);
      const ok = b && (await getMember(db, b.conversation_id, req.user.id));
      if (!ok) throw new HttpError(404, 'Файл не найден.');
      res.set({
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(b.size),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      res.end(Buffer.from(b.data));
    })
  );

  r.delete(
    '/files/:id',
    ah(async (req, res) => {
      await db.run('DELETE FROM blobs WHERE id = ? AND owner_id = ?', [String(req.params.id).slice(0, 40), req.user.id]);
      res.json({ ok: true });
    })
  );

  r.get(
    '/storage',
    ah(async (req, res) => {
      const used = await db.get('SELECT COALESCE(SUM(size), 0) AS n, COUNT(*) AS c FROM blobs WHERE owner_id = ?', [req.user.id]);
      res.json({ usedBytes: Number(used.n), files: Number(used.c), quotaBytes: cfg.userQuotaMb * 1024 * 1024, maxFileBytes: cfg.maxUploadMb * 1024 * 1024 });
    })
  );

  return r;
}
