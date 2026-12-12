import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';
import { loadSelf, LANGS } from './auth.js';
import { sharedAudience, memberIds, getMember } from '../chat.js';
import { checkEnvelopes, MID_RE } from '../messages.js';
import { hashRecovery, newRecoveryCodes, newSecret, openSecret, otpauthUrl, sealSecret, verifyTotp } from '../totp.js';

export const THEMES = ['default', 'ocean', 'forest', 'sunset', 'midnight', 'rose', 'mono'];
export const TTL_OPTIONS = [3600, 86400, 604800];
const MAX_FOLDERS = 20;
const MAX_SCHEDULED = 50;
const MAX_REMINDERS = 100;

/** Привязывается к запросу пользователя; проверяет членство в чате. */
export function accountRoutes(ctx) {
  const { db, cfg, hub, audit, sanctions } = ctx;
  const r = Router();
  r.use(requireAuth);
  const sec = limiter(cfg.limits.login, 'Слишком много попыток. Попробуйте позже.');
  const self = async (req) => loadSelf(db, req.user.id);

  async function mustBeMember(req, idParam = 'id') {
    const id = parseInt(req.params[idParam], 10);
    const conv = Number.isInteger(id) ? await db.get('SELECT * FROM conversations WHERE id = ?', [id]) : null;
    const member = conv ? await getMember(db, id, req.user.id) : null;
    if (!conv || !member) throw new HttpError(404, 'Чат не найден.');
    return { conv, member };
  }

  // ---------- Язык ----------
  r.patch('/me/lang', ah(async (req, res) => {
    const lang = v.oneOf(req.body?.lang, 'Язык', LANGS, { field: 'lang' });
    await db.run('UPDATE users SET lang = ? WHERE id = ?', [lang, req.user.id]);
    res.json({ user: await self(req) });
  }));

  // ---------- Двухфакторная аутентификация (TOTP) ----------
  async function checkPassword(req) {
    const row = await db.get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    if (typeof req.body?.password !== 'string' || !(await bcrypt.compare(req.body.password, row.password_hash))) {
      throw new HttpError(400, 'Пароль указан неверно.', 'password');
    }
  }

  /** Проверяет код TOTP или резервный код текущего пользователя (с защитой от повторного использования). */
  async function checkSecondFactor(userId, code) {
    const u = await db.get('SELECT totp_secret, totp_last_step FROM users WHERE id = ?', [userId]);
    const c = typeof code === 'string' ? code.trim() : '';
    if (/^\d{6}$/.test(c) && u?.totp_secret) {
      const step = verifyTotp(openSecret(cfg, u.totp_secret), c);
      if (step !== null && step > Number(u.totp_last_step)) {
        const { changes } = await db.run('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?', [step, userId, step]);
        return changes > 0;
      }
      return false;
    }
    if (c) {
      const { changes } = await db.run('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', [nowIso(), userId, hashRecovery(c)]);
      return changes > 0;
    }
    return false;
  }

  async function makeRecovery(userId) {
    const codes = newRecoveryCodes(10);
    await db.run('DELETE FROM recovery_codes WHERE user_id = ?', [userId]);
    for (const c of codes) await db.run('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)', [userId, hashRecovery(c)]);
    return codes;
  }

  r.post('/me/2fa/setup', sec, ah(async (req, res) => {
    await checkPassword(req);
    const cur = await db.get('SELECT totp_enabled, username FROM users WHERE id = ?', [req.user.id]);
    if (cur.totp_enabled) throw new HttpError(409, 'Двухфакторная аутентификация уже включена.');
    const secret = newSecret();
    await db.run('UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_last_step = 0 WHERE id = ?', [sealSecret(cfg, secret), req.user.id]);
    res.json({ secret, otpauth: otpauthUrl(secret, cur.username, cfg.siteName || 'GameVault') });
  }));

  r.post('/me/2fa/enable', sec, ah(async (req, res) => {
    const u = await db.get('SELECT totp_secret, totp_enabled FROM users WHERE id = ?', [req.user.id]);
    if (u.totp_enabled) throw new HttpError(409, 'Двухфакторная аутентификация уже включена.');
    if (!u.totp_secret) throw bad('Сначала начните настройку.');
    const step = verifyTotp(openSecret(cfg, u.totp_secret), String(req.body?.code ?? ''));
    if (step === null) throw new HttpError(400, 'Неверный код. Проверьте время на телефоне и попробуйте ещё раз.', 'code');
    await db.run('UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?', [step, req.user.id]);
    const codes = await makeRecovery(req.user.id);
    await audit({ actor: req.user.id, event: '2fa_enabled', ip: req.ip });
    await sanctions.notice(req.user.id, 'security', { what: '2fa_enabled' });
    res.json({ recoveryCodes: codes, user: await self(req) });
  }));

  r.post('/me/2fa/disable', sec, ah(async (req, res) => {
    await checkPassword(req);
    const u = await db.get('SELECT totp_enabled FROM users WHERE id = ?', [req.user.id]);
    if (!u.totp_enabled) throw bad('Двухфакторная аутентификация не включена.');
    if (!(await checkSecondFactor(req.user.id, req.body?.code))) throw new HttpError(400, 'Неверный код подтверждения.', 'code');
    await db.run('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = 0 WHERE id = ?', [req.user.id]);
    await db.run('DELETE FROM recovery_codes WHERE user_id = ?', [req.user.id]);
    await audit({ actor: req.user.id, event: '2fa_disabled', ip: req.ip });
    res.json({ user: await self(req) });
  }));

  r.post('/me/2fa/recovery', sec, ah(async (req, res) => {
    await checkPassword(req);
    const u = await db.get('SELECT totp_enabled FROM users WHERE id = ?', [req.user.id]);
    if (!u.totp_enabled) throw bad('Двухфакторная аутентификация не включена.');
    if (!(await checkSecondFactor(req.user.id, req.body?.code))) throw new HttpError(400, 'Неверный код подтверждения.', 'code');
    res.json({ recoveryCodes: await makeRecovery(req.user.id) });
  }));

  r.get('/me/2fa', ah(async (req, res) => {
    const left = Number((await db.get('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL', [req.user.id])).n);
    res.json({ enabled: !!req.user.totp_enabled, recoveryLeft: left });
  }));

  // ---------- Устройства и сеансы ----------
  r.get('/me/devices', ah(async (req, res) => {
    const rows = await db.all('SELECT device_hash, label, first_seen_at, last_seen_at FROM known_devices WHERE user_id = ? ORDER BY last_seen_at DESC LIMIT 50', [req.user.id]);
    res.json({ items: rows.map((d) => ({ id: d.device_hash.slice(0, 16), label: d.label, firstSeenAt: d.first_seen_at, lastSeenAt: d.last_seen_at })) });
  }));

  r.delete('/me/devices/:id', ah(async (req, res) => {
    const id = String(req.params.id).slice(0, 16);
    if (!/^[0-9a-f]{16}$/.test(id)) throw new HttpError(404, 'Устройство не найдено.');
    await db.run('DELETE FROM known_devices WHERE user_id = ? AND substr(device_hash, 1, 16) = ?', [req.user.id, id]);
    res.json({ ok: true });
  }));

  r.post('/me/sessions/end-others', ah(async (req, res) => {
    const others = await db.all('SELECT id FROM sessions WHERE user_id = ? AND id != ?', [req.user.id, req.sessionId]);
    await db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', [req.user.id, req.sessionId]);
    for (const s of others) hub.disconnectSession(s.id);
    await audit({ actor: req.user.id, event: 'sessions_ended_others', ip: req.ip, meta: { n: others.length } });
    res.json({ ended: others.length });
  }));

  // ---------- Ghost Mode ----------
  const GHOST = { presence_mode: 'invisible', privacy_last_seen: 'nobody', privacy_message: 'contacts', privacy_receipts: 0, privacy_profile: 'contacts', hidden_from_search: 1 };
  r.post('/me/ghost', ah(async (req, res) => {
    const enable = !!req.body?.enabled;
    const cur = await db.get('SELECT ghost_mode, ghost_prev, presence_mode, privacy_last_seen, privacy_message, privacy_receipts, privacy_profile, hidden_from_search FROM users WHERE id = ?', [req.user.id]);
    if (enable && !cur.ghost_mode) {
      const prev = {};
      for (const k of Object.keys(GHOST)) prev[k] = cur[k];
      const keys = Object.keys(GHOST);
      await db.run(`UPDATE users SET ghost_mode = 1, ghost_prev = ?, ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [JSON.stringify(prev), ...keys.map((k) => GHOST[k]), req.user.id]);
    } else if (!enable && cur.ghost_mode) {
      let prev = {};
      try { prev = JSON.parse(cur.ghost_prev || '{}'); } catch { /* ignore */ }
      const keys = Object.keys(GHOST).filter((k) => prev[k] !== undefined);
      await db.run(`UPDATE users SET ghost_mode = 0, ghost_prev = NULL${keys.length ? ', ' + keys.map((k) => `${k} = ?`).join(', ') : ''} WHERE id = ?`, [...keys.map((k) => prev[k]), req.user.id]);
    }
    await audit({ actor: req.user.id, event: enable ? 'ghost_on' : 'ghost_off', ip: req.ip });
    await hub.presenceChanged(req.user.id);
    hub.emit(await sharedAudience(db, req.user.id), { t: 'user', id: req.user.id });
    res.json({ user: await self(req) });
  }));

  // ---------- Privacy Score ----------
  r.get('/me/privacy-score', ah(async (req, res) => {
    const u = await db.get(
      'SELECT totp_enabled, privacy_last_seen, privacy_message, privacy_receipts, privacy_profile, hidden_from_search, presence_mode, email_verified_at FROM users WHERE id = ?', [req.user.id]
    );
    const [backup, sess, blocks] = await Promise.all([
      db.get('SELECT 1 AS x FROM key_backups WHERE user_id = ?', [req.user.id]),
      db.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?', [req.user.id, nowIso()]),
      db.get('SELECT COUNT(*) AS n FROM blocks WHERE blocker_id = ?', [req.user.id]),
    ]);
    // id — ключ рекомендации (клиент переводит на выбранный язык); weight — вклад в оценку
    const checks = [
      { id: 'twofa', weight: 25, ok: !!u.totp_enabled },
      { id: 'email_verified', weight: 5, ok: !!u.email_verified_at },
      { id: 'last_seen', weight: 10, ok: u.privacy_last_seen !== 'everyone' },
      { id: 'messages', weight: 15, ok: u.privacy_message === 'contacts' },
      { id: 'profile', weight: 10, ok: u.privacy_profile !== 'everyone' },
      { id: 'search', weight: 10, ok: !!u.hidden_from_search },
      { id: 'receipts', weight: 5, ok: !u.privacy_receipts },
      { id: 'key_backup', weight: 10, ok: !!backup },
      { id: 'sessions', weight: 10, ok: Number(sess.n) <= 3 },
    ];
    const total = checks.reduce((a, c) => a + c.weight, 0);
    const score = Math.round((checks.filter((c) => c.ok).reduce((a, c) => a + c.weight, 0) / total) * 100);
    res.json({ score, level: score >= 80 ? 'high' : score >= 50 ? 'medium' : 'low', checks, blocked: Number(blocks.n) });
  }));

  // ---------- Папки чатов ----------
  const folderShape = (f, chats) => ({ id: f.id, name: f.name, position: f.position, chatIds: chats.filter((c) => c.folder_id === f.id).map((c) => c.conversation_id) });
  async function folderList(userId) {
    const folders = await db.all('SELECT id, name, position FROM chat_folders WHERE user_id = ? ORDER BY position, id', [userId]);
    const chats = folders.length
      ? await db.all(`SELECT folder_id, conversation_id FROM folder_chats WHERE folder_id IN (${folders.map(() => '?').join(',')})`, folders.map((f) => f.id))
      : [];
    return folders.map((f) => folderShape(f, chats));
  }
  const loadFolder = async (req) => {
    const id = parseInt(req.params.id, 10);
    const f = Number.isInteger(id) ? await db.get('SELECT * FROM chat_folders WHERE id = ? AND user_id = ?', [id, req.user.id]) : null;
    if (!f) throw new HttpError(404, 'Папка не найдена.');
    return f;
  };
  /** Оставляет только чаты, где пользователь состоит (чужие чаты в папку положить нельзя). */
  async function mineOnly(userId, ids) {
    if (!Array.isArray(ids) || ids.length > 300) throw bad('Некорректный список чатов.');
    const clean = [...new Set(ids.map((x) => v.int(x, 'Чат', { min: 1, max: 2 ** 31 - 1 })))];
    if (!clean.length) return [];
    const rows = await db.all(`SELECT conversation_id FROM conversation_members WHERE user_id = ? AND conversation_id IN (${clean.map(() => '?').join(',')})`, [userId, ...clean]);
    return rows.map((x) => x.conversation_id);
  }

  r.get('/folders', ah(async (req, res) => res.json({ items: await folderList(req.user.id) })));

  r.post('/folders', ah(async (req, res) => {
    const name = v.line(req.body?.name, 'Название папки', { min: 1, max: 30, field: 'name' });
    const n = Number((await db.get('SELECT COUNT(*) AS n FROM chat_folders WHERE user_id = ?', [req.user.id])).n);
    if (n >= MAX_FOLDERS) throw bad(`Можно создать не больше ${MAX_FOLDERS} папок.`);
    const chats = req.body?.chatIds ? await mineOnly(req.user.id, req.body.chatIds) : [];
    const f = await db.tx(async (t) => {
      const row = await t.get('INSERT INTO chat_folders (user_id, name, position, created_at) VALUES (?, ?, ?, ?) RETURNING id', [req.user.id, name, n, nowIso()]);
      for (const c of chats) await t.run('INSERT INTO folder_chats (folder_id, conversation_id) VALUES (?, ?)', [row.id, c]);
      return row;
    });
    res.status(201).json({ id: f.id, items: await folderList(req.user.id) });
  }));

  r.patch('/folders/:id', ah(async (req, res) => {
    const f = await loadFolder(req);
    if (req.body?.name !== undefined) {
      await db.run('UPDATE chat_folders SET name = ? WHERE id = ?', [v.line(req.body.name, 'Название папки', { min: 1, max: 30, field: 'name' }), f.id]);
    }
    if (req.body?.chatIds !== undefined) {
      const chats = await mineOnly(req.user.id, req.body.chatIds);
      await db.tx(async (t) => {
        await t.run('DELETE FROM folder_chats WHERE folder_id = ?', [f.id]);
        for (const c of chats) await t.run('INSERT INTO folder_chats (folder_id, conversation_id) VALUES (?, ?)', [f.id, c]);
      });
    }
    res.json({ items: await folderList(req.user.id) });
  }));

  r.delete('/folders/:id', ah(async (req, res) => {
    const f = await loadFolder(req);
    await db.run('DELETE FROM chat_folders WHERE id = ?', [f.id]);
    res.json({ items: await folderList(req.user.id) });
  }));

  // ---------- Темы чатов (личное оформление: видит только сам пользователь) ----------
  r.put('/conversations/:id/theme', ah(async (req, res) => {
    const { conv } = await mustBeMember(req);
    const theme = req.body?.theme == null ? null : v.oneOf(req.body.theme, 'Тема', THEMES, { field: 'theme' });
    await db.run('UPDATE conversation_members SET theme = ? WHERE conversation_id = ? AND user_id = ?', [theme, conv.id, req.user.id]);
    res.json({ theme });
  }));

  // ---------- Временные чаты (автоудаление) ----------
  r.put('/conversations/:id/ttl', ah(async (req, res) => {
    const { conv, member } = await mustBeMember(req);
    if (conv.kind === 'saved') throw bad('Для «Избранного» автоудаление недоступно.');
    if (conv.kind === 'group' && member.role !== 'owner' && member.role !== 'admin') throw new HttpError(403, 'Менять автоудаление могут администраторы группы.');
    const ttl = req.body?.seconds == null ? null : v.int(req.body.seconds, 'Срок', { min: 1, max: 2 ** 31 - 1, field: 'seconds' });
    if (ttl !== null && !TTL_OPTIONS.includes(ttl)) throw bad('Допустимые сроки: 1 час, 1 день, 7 дней.', 'seconds');
    await db.run('UPDATE conversations SET ttl_seconds = ? WHERE id = ?', [ttl, conv.id]);
    await audit({ actor: req.user.id, event: 'chat_ttl', target: conv.id, ip: req.ip, old: conv.ttl_seconds, next: ttl });
    hub.emit(await memberIds(db, conv.id), { t: 'conv', id: conv.id });
    res.json({ ttlSeconds: ttl });
  }));

  // ---------- Отложенные сообщения ----------
  // Сообщение шифруется на устройстве заранее; сервер хранит только шифртекст и время отправки.
  // В момент отправки состав участников и ключи перепроверяются — если изменились, отправка отменяется с уведомлением.
  r.post('/conversations/:id/scheduled', ah(async (req, res) => {
    const { conv } = await mustBeMember(req);
    if (req.user.mute) throw new HttpError(403, 'Вам временно запрещено отправлять сообщения.', undefined, 'muted');
    const b = req.body || {};
    if (typeof b.mid !== 'string' || !MID_RE.test(b.mid)) throw bad('Некорректный идентификатор сообщения.');
    const at = Date.parse(b.sendAt);
    if (!Number.isFinite(at) || at < Date.now() + 5_000) throw bad('Время отправки должно быть в будущем.', 'sendAt');
    if (at > Date.now() + 30 * 86400_000) throw bad('Можно запланировать не дальше чем на 30 дней.', 'sendAt');
    const n = Number((await db.get(`SELECT COUNT(*) AS n FROM scheduled_messages WHERE user_id = ? AND status = 'pending'`, [req.user.id])).n);
    if (n >= MAX_SCHEDULED) throw bad(`Не больше ${MAX_SCHEDULED} запланированных сообщений.`);
    const members = await memberIds(db, conv.id);
    const { prepared, senderKeyId } = await checkEnvelopes(db, req.user, b.envelopes, members);
    const stored = Object.fromEntries(prepared.map((p) => [p.uid, p.text]));
    const row = await db.get(
      `INSERT INTO scheduled_messages (user_id, conversation_id, client_mid, sender_key_id, envelopes, send_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [req.user.id, conv.id, b.mid, senderKeyId, JSON.stringify(stored), new Date(at).toISOString(), nowIso()]
    );
    res.status(201).json({ id: row.id, sendAt: new Date(at).toISOString() });
  }));

  r.get('/scheduled', ah(async (req, res) => {
    const rows = await db.all(
      `SELECT id, conversation_id, client_mid, envelopes, send_at, status, error, sent_at FROM scheduled_messages
        WHERE user_id = ? AND status IN ('pending', 'failed') ORDER BY send_at LIMIT 100`, [req.user.id]
    );
    res.json({
      items: rows.map((s) => {
        let own = null;
        try { own = JSON.parse(JSON.parse(s.envelopes)[req.user.id]); } catch { /* ignore */ }
        // Клиент расшифровывает собственный конверт и показывает текст запланированного сообщения
        return { id: s.id, conversationId: s.conversation_id, mid: s.client_mid, sendAt: s.send_at, status: s.status, error: s.error, envelope: own };
      }),
    });
  }));

  r.delete('/scheduled/:id', ah(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { changes } = await db.run(`DELETE FROM scheduled_messages WHERE id = ? AND user_id = ? AND status IN ('pending', 'failed')`, [Number.isInteger(id) ? id : 0, req.user.id]);
    if (!changes) throw new HttpError(404, 'Запланированное сообщение не найдено.');
    res.json({ ok: true });
  }));

  // ---------- Напоминания о сообщениях (только идентификаторы; текст не покидает устройство) ----------
  r.post('/conversations/:id/messages/:messageId/remind', ah(async (req, res) => {
    const { conv } = await mustBeMember(req);
    const mid = parseInt(req.params.messageId, 10);
    const m = Number.isInteger(mid)
      ? await db.get(
        `SELECT g.id FROM messages g JOIN message_envelopes e ON e.message_id = g.id AND e.recipient_id = ?
          WHERE g.id = ? AND g.conversation_id = ? AND g.deleted_at IS NULL AND g.kind = 'm'`, [req.user.id, mid, conv.id])
      : null;
    if (!m) throw new HttpError(404, 'Сообщение не найдено.');
    const at = Date.parse(req.body?.remindAt);
    if (!Number.isFinite(at) || at < Date.now() + 5_000) throw bad('Время напоминания должно быть в будущем.', 'remindAt');
    if (at > Date.now() + 366 * 86400_000) throw bad('Напоминание можно поставить не дальше чем на год.', 'remindAt');
    const n = Number((await db.get('SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND fired_at IS NULL', [req.user.id])).n);
    if (n >= MAX_REMINDERS) throw bad(`Не больше ${MAX_REMINDERS} активных напоминаний.`);
    const row = await db.get(
      'INSERT INTO reminders (user_id, conversation_id, message_id, remind_at, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
      [req.user.id, conv.id, m.id, new Date(at).toISOString(), nowIso()]
    );
    res.status(201).json({ id: row.id, remindAt: new Date(at).toISOString() });
  }));

  r.get('/reminders', ah(async (req, res) => {
    const rows = await db.all(
      `SELECT r.id, r.conversation_id, r.message_id, r.remind_at, r.fired_at, g.seq
         FROM reminders r JOIN messages g ON g.id = r.message_id WHERE r.user_id = ? ORDER BY r.remind_at DESC LIMIT 100`, [req.user.id]
    );
    res.json({ items: rows.map((x) => ({ id: x.id, conversationId: x.conversation_id, messageId: x.message_id, seq: x.seq, remindAt: x.remind_at, firedAt: x.fired_at })) });
  }));

  r.delete('/reminders/:id', ah(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { changes } = await db.run('DELETE FROM reminders WHERE id = ? AND user_id = ?', [Number.isInteger(id) ? id : 0, req.user.id]);
    if (!changes) throw new HttpError(404, 'Напоминание не найдено.');
    res.json({ ok: true });
  }));

  return r;
}
