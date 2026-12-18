import crypto from 'node:crypto';
import express, { Router } from 'express';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';
import { PUBLIC_COLS, publicShape, viewerContext, scamFlags } from '../users.js';
import { loadSelf } from './auth.js';
import { sharedAudience } from '../chat.js';

/** Идентификатор ключа: первые 16 байт SHA-256 от "x.y", base64url. Клиент считает так же (public/js/crypto.js). */
export function keyIdOf(jwk) {
  return crypto.createHash('sha256').update(`${jwk.x}.${jwk.y}`).digest().subarray(0, 16).toString('base64url');
}

function cleanPublicJwk(j) {
  if (!j || typeof j !== 'object' || j.kty !== 'EC' || j.crv !== 'P-256' || 'd' in j) throw bad('Некорректный публичный ключ.');
  const { x, y } = j;
  if (typeof x !== 'string' || typeof y !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(x) || !/^[A-Za-z0-9_-]{43}$/.test(y)) {
    throw bad('Некорректный публичный ключ.');
  }
  const clean = { kty: 'EC', crv: 'P-256', x, y };
  try {
    crypto.createPublicKey({ key: clean, format: 'jwk' }); // проверка, что точка лежит на кривой
  } catch {
    throw bad('Некорректный публичный ключ.');
  }
  return clean;
}

export function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export function userRoutes(ctx) {
  const { db, cfg, hub, audit } = ctx;
  const r = Router();
  const searchLimit = limiter(cfg.limits.search, 'Слишком много поисковых запросов. Подождите минуту.');
  const imageBody = express.raw({ type: () => true, limit: `${cfg.maxAvatarKb + 10}kb` });

  r.use(requireAuth);

  const shapeOne = async (row, viewerId) => {
    const out = publicShape(row, await viewerContext(db, viewerId, hub));
    out.scamWarning = (await scamFlags(db, [row.id])).has(row.id);
    return out;
  };

  // ---------- Мой профиль ----------
  r.patch(
    '/me/profile',
    ah(async (req, res) => {
      const b = req.body || {};
      const display = v.displayName(b.displayName);
      const bio = v.text(b.bio, 'О себе', { required: false, max: 200, field: 'bio' });
      const statusText = v.line(b.statusText, 'Статус', { required: false, max: 60, field: 'statusText' });
      const emoji = v.line(b.statusEmoji ?? '', 'Эмодзи статуса', { required: false, max: 8, field: 'statusEmoji' });
      await db.run('UPDATE users SET display_name = ?, bio = ?, status_text = ?, status_emoji = ? WHERE id = ?', [display, bio, statusText, emoji, req.user.id]);
      hub.emit(await sharedAudience(db, req.user.id), { t: 'user', id: req.user.id });
      res.json({ user: await loadSelf(db, req.user.id) });
    })
  );

  r.put(
    '/me/avatar',
    imageBody,
    ah(async (req, res) => {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Выберите изображение.');
      if (buf.length > cfg.maxAvatarKb * 1024) throw bad(`Изображение слишком большое (максимум ${cfg.maxAvatarKb} КБ).`);
      const type = sniffImage(buf);
      if (!type) throw bad('Допустимы только изображения JPEG, PNG и WebP.');
      await db.run('UPDATE users SET avatar = ?, avatar_type = ?, avatar_version = avatar_version + 1 WHERE id = ?', [buf, type, req.user.id]);
      hub.emit(await sharedAudience(db, req.user.id), { t: 'user', id: req.user.id });
      res.json({ user: await loadSelf(db, req.user.id) });
    })
  );

  r.delete(
    '/me/avatar',
    ah(async (req, res) => {
      await db.run('UPDATE users SET avatar = NULL, avatar_type = NULL, avatar_version = 0 WHERE id = ?', [req.user.id]);
      hub.emit(await sharedAudience(db, req.user.id), { t: 'user', id: req.user.id });
      res.json({ user: await loadSelf(db, req.user.id) });
    })
  );

  r.get(
    '/users/:id/avatar',
    ah(async (req, res) => {
      const id = parseInt(req.params.id, 10);
      const row = Number.isInteger(id) ? await db.get('SELECT avatar, avatar_type FROM users WHERE id = ? AND status != ?', [id, 'deleted']) : null;
      if (!row?.avatar) throw new HttpError(404, 'Нет аватара.');
      res.set({
        'Content-Type': row.avatar_type,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=86400',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      res.end(Buffer.from(row.avatar));
    })
  );

  r.patch(
    '/me/privacy',
    ah(async (req, res) => {
      const b = req.body || {};
      const cur = await db.get('SELECT privacy_last_seen, privacy_message, privacy_receipts, privacy_profile, hidden_from_search FROM users WHERE id = ?', [req.user.id]);
      const lastSeen = b.lastSeen === undefined ? cur.privacy_last_seen : v.oneOf(b.lastSeen, 'Последний визит', ['everyone', 'contacts', 'nobody'], { field: 'lastSeen' });
      const message = b.message === undefined ? cur.privacy_message : v.oneOf(b.message, 'Кто может писать', ['everyone', 'contacts'], { field: 'message' });
      const profile = b.profile === undefined ? cur.privacy_profile : v.oneOf(b.profile, 'Кто видит профиль', ['everyone', 'contacts', 'nobody'], { field: 'profile' });
      const receipts = b.receipts === undefined ? cur.privacy_receipts : b.receipts === false ? 0 : 1;
      const hidden = b.hiddenFromSearch === undefined ? cur.hidden_from_search : b.hiddenFromSearch ? 1 : 0;
      await db.run(
        'UPDATE users SET privacy_last_seen = ?, privacy_message = ?, privacy_receipts = ?, privacy_profile = ?, hidden_from_search = ? WHERE id = ?',
        [lastSeen, message, receipts, profile, hidden, req.user.id]
      );
      hub.emit(await sharedAudience(db, req.user.id), { t: 'user', id: req.user.id });
      res.json({ user: await loadSelf(db, req.user.id) });
    })
  );

  r.patch(
    '/me/presence',
    ah(async (req, res) => {
      const mode = v.oneOf(req.body?.mode, 'Статус', ['online', 'dnd', 'invisible'], { field: 'mode' });
      await db.run('UPDATE users SET presence_mode = ? WHERE id = ?', [mode, req.user.id]);
      await hub.presenceChanged(req.user.id);
      res.json({ user: await loadSelf(db, req.user.id) });
    })
  );

  // ---------- Поиск и профили ----------
  r.get(
    '/users/search',
    searchLimit,
    ah(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().replace(/^@/, '') : '';
      if (q.length < 2) return res.json({ items: [] });
      const like = q.slice(0, 24).replace(/[\\%_]/g, (m) => '\\' + m);
      const bs = await db.get(`SELECT value FROM economy_settings WHERE key = 'verify_search_boost'`);
      const boost = !bs || bs.value !== '0';
      const rows = await db.all(
        `SELECT ${PUBLIC_COLS} FROM users u
         WHERE u.status = 'active' AND u.id != ? AND u.username_lc LIKE ? ESCAPE '\\'
           AND (u.hidden_from_search = 0 OR u.username_lc = ?)
           AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = u.id AND b.blocked_id = ?)
         ORDER BY CASE WHEN u.username_lc = ? THEN 0 ELSE 1 END, ${boost ? '(CASE WHEN EXISTS (SELECT 1 FROM verifications vv WHERE vv.user_id = u.id) THEN 0 ELSE 1 END),' : ''} u.username_lc LIMIT 20`,
        [req.user.id, `%${like}%`, q, req.user.id, q]
      );
      const vc = await viewerContext(db, req.user.id, hub);
      const flags = await scamFlags(db, rows.map((u) => u.id));
      res.json({ items: rows.map((u) => ({ ...publicShape(u, vc), scamWarning: flags.has(u.id) })) });
    })
  );

  r.get(
    '/users/by-username/:username',
    ah(async (req, res) => {
      const row = await db.get(`SELECT ${PUBLIC_COLS} FROM users u WHERE u.username_lc = ? AND u.status = 'active'`, [String(req.params.username).toLowerCase()]);
      if (!row) throw new HttpError(404, 'Пользователь не найден.');
      const blocked = await db.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [row.id, req.user.id]);
      if (blocked) throw new HttpError(404, 'Пользователь не найден.');
      res.json({ user: await shapeOne(row, req.user.id) });
    })
  );

  r.get(
    '/users/:id',
    ah(async (req, res) => {
      const id = parseInt(req.params.id, 10);
      const row = Number.isInteger(id) ? await db.get(`SELECT ${PUBLIC_COLS} FROM users u WHERE u.id = ?`, [id]) : null;
      if (!row) throw new HttpError(404, 'Пользователь не найден.');
      res.json({ user: await shapeOne(row, req.user.id) });
    })
  );

  // ---------- Контакты ----------
  r.get(
    '/contacts',
    ah(async (req, res) => {
      const rows = await db.all(
        `SELECT ${PUBLIC_COLS} FROM contacts c JOIN users u ON u.id = c.contact_id WHERE c.owner_id = ? AND u.status = 'active' ORDER BY u.display_name`,
        [req.user.id]
      );
      const vc = await viewerContext(db, req.user.id, hub);
      res.json({ items: rows.map((u) => publicShape(u, vc)) });
    })
  );

  r.post(
    '/contacts',
    ah(async (req, res) => {
      const id = v.int(req.body?.userId, 'Пользователь', { min: 1, max: 2 ** 31 - 1, field: 'userId' });
      if (id === req.user.id) throw bad('Нельзя добавить самого себя.');
      const u = await db.get(`SELECT id FROM users WHERE id = ? AND status = 'active'`, [id]);
      if (!u) throw new HttpError(404, 'Пользователь не найден.');
      await db.run('INSERT INTO contacts (owner_id, contact_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [req.user.id, id, nowIso()]);
      res.status(201).json({ ok: true });
    })
  );

  r.delete(
    '/contacts/:id',
    ah(async (req, res) => {
      await db.run('DELETE FROM contacts WHERE owner_id = ? AND contact_id = ?', [req.user.id, parseInt(req.params.id, 10) || 0]);
      res.json({ ok: true });
    })
  );

  // ---------- Чёрный список ----------
  r.get(
    '/blocks',
    ah(async (req, res) => {
      const rows = await db.all(`SELECT ${PUBLIC_COLS} FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY u.username_lc`, [req.user.id]);
      const vc = await viewerContext(db, req.user.id, hub);
      res.json({ items: rows.map((u) => publicShape(u, vc)) });
    })
  );

  r.post(
    '/blocks',
    ah(async (req, res) => {
      const id = v.int(req.body?.userId, 'Пользователь', { min: 1, max: 2 ** 31 - 1, field: 'userId' });
      if (id === req.user.id) throw bad('Нельзя заблокировать самого себя.');
      const u = await db.get('SELECT id, role FROM users WHERE id = ?', [id]);
      if (!u) throw new HttpError(404, 'Пользователь не найден.');
      await db.run('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [req.user.id, id, nowIso()]);
      await db.run('DELETE FROM contacts WHERE owner_id = ? AND contact_id = ?', [req.user.id, id]);
      await audit({ actor: req.user.id, event: 'user_blocked', target: id, ip: req.ip });
      hub.emit([id], { t: 'user', id: req.user.id });
      res.status(201).json({ ok: true });
    })
  );

  r.delete(
    '/blocks/:id',
    ah(async (req, res) => {
      await db.run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [req.user.id, parseInt(req.params.id, 10) || 0]);
      res.json({ ok: true });
    })
  );

  // ---------- Публичные ключи шифрования ----------
  const keyLimit = limiter(cfg.limits.keys, 'Слишком много операций с ключами. Попробуйте позже.');

  r.put(
    '/keys',
    keyLimit,
    ah(async (req, res) => {
      const jwk = cleanPublicJwk(req.body?.publicJwk);
      const keyId = keyIdOf(jwk);
      await db.tx(async (t) => {
        await t.run('UPDATE user_keys SET is_current = 0 WHERE user_id = ?', [req.user.id]);
        const ex = await t.get('SELECT id FROM user_keys WHERE user_id = ? AND key_id = ?', [req.user.id, keyId]);
        if (ex) await t.run('UPDATE user_keys SET is_current = 1 WHERE id = ?', [ex.id]);
        else await t.run('INSERT INTO user_keys (user_id, key_id, public_jwk, is_current, created_at) VALUES (?, ?, ?, 1, ?)', [req.user.id, keyId, JSON.stringify(jwk), nowIso()]);
      });
      await audit({ actor: req.user.id, event: 'key_published', ip: req.ip });
      hub.emit(await sharedAudience(db, req.user.id), { t: 'key', id: req.user.id });
      res.json({ keyId });
    })
  );

  r.get(
    '/keys/:userId',
    ah(async (req, res) => {
      const id = parseInt(req.params.userId, 10);
      const k = Number.isInteger(id) ? await db.get('SELECT key_id, public_jwk FROM user_keys WHERE user_id = ? AND is_current = 1', [id]) : null;
      if (!k) throw new HttpError(404, 'У пользователя пока нет ключа шифрования.');
      res.json({ userId: id, keyId: k.key_id, publicJwk: JSON.parse(k.public_jwk) });
    })
  );

  r.get(
    '/keys/:userId/:keyId',
    ah(async (req, res) => {
      const id = parseInt(req.params.userId, 10);
      const k = Number.isInteger(id) ? await db.get('SELECT key_id, public_jwk, is_current FROM user_keys WHERE user_id = ? AND key_id = ?', [id, String(req.params.keyId).slice(0, 40)]) : null;
      if (!k) throw new HttpError(404, 'Ключ не найден.');
      res.json({ userId: id, keyId: k.key_id, publicJwk: JSON.parse(k.public_jwk), current: !!k.is_current });
    })
  );

  // Резервная копия: сервер хранит только то, что уже зашифровано парольной фразой на устройстве
  r.get(
    '/key-backup',
    ah(async (req, res) => {
      const b = await db.get('SELECT blob, updated_at FROM key_backups WHERE user_id = ?', [req.user.id]);
      res.json({ backup: b ? { blob: b.blob, updatedAt: b.updated_at } : null });
    })
  );

  r.put(
    '/key-backup',
    keyLimit,
    ah(async (req, res) => {
      const blob = req.body?.blob;
      if (typeof blob !== 'string' || blob.length < 50 || blob.length > 60_000) throw bad('Некорректная резервная копия.');
      let parsed;
      try { parsed = JSON.parse(blob); } catch { throw bad('Некорректная резервная копия.'); }
      if (parsed?.v !== 1 || typeof parsed.ct !== 'string') throw bad('Некорректная резервная копия.');
      await db.run(
        'INSERT INTO key_backups (user_id, blob, updated_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET blob = excluded.blob, updated_at = excluded.updated_at',
        [req.user.id, blob, nowIso()]
      );
      await audit({ actor: req.user.id, event: 'key_backup_saved', ip: req.ip });
      res.json({ ok: true });
    })
  );

  r.delete(
    '/key-backup',
    ah(async (req, res) => {
      await db.run('DELETE FROM key_backups WHERE user_id = ?', [req.user.id]);
      res.json({ ok: true });
    })
  );

  return r;
}
