import express, { Router } from 'express';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { requireAuth } from '../auth.js';
import { sniffImage } from './users.js';

export const NEWS_CATEGORIES = ['news', 'updates', 'maintenance', 'important'];
const MAX_IMAGE = 2 * 1024 * 1024;
const isLive = (p, now = nowIso()) => p.status === 'published' && (!p.publish_at || p.publish_at <= now);
const stateOf = (p) => (p.status === 'draft' ? 'draft' : isLive(p) ? 'published' : 'scheduled');

const shape = (p, { full = true, read = false } = {}) => ({
  id: p.id, title: p.title, category: p.category, pinned: !!p.pinned, important: !!p.important,
  excerpt: p.body.length > 220 ? p.body.slice(0, 220) + '…' : p.body,
  ...(full ? { body: p.body } : {}),
  imageUrl: p.image_type ? `/api/news/${p.id}/image?v=${encodeURIComponent(p.updated_at)}` : null,
  publishAt: p.publish_at, createdAt: p.created_at, updatedAt: p.updated_at, read,
});

/**
 * Рассылает уведомления о важных опубликованных объявлениях (один раз на пост).
 * Вызывается при публикации и по таймеру — для запланированных постов.
 */
export async function notifyDueNews({ db, hub }) {
  const now = nowIso();
  const due = await db.all(
    `SELECT id, title FROM news_posts WHERE status = 'published' AND important = 1 AND notified_at IS NULL AND (publish_at IS NULL OR publish_at <= ?)`, [now]
  );
  for (const p of due) {
    const { changes } = await db.run('UPDATE news_posts SET notified_at = ? WHERE id = ? AND notified_at IS NULL', [now, p.id]);
    if (!changes) continue; // другой процесс уже разослал
    await db.run(
      `INSERT INTO notices (user_id, kind, data, created_at) SELECT id, 'news', ?, ? FROM users WHERE status = 'active'`,
      [JSON.stringify({ id: p.id, title: p.title.slice(0, 120) }), now]
    );
    hub?.emit([...hub.byUser.keys()], { t: 'notice', kind: 'news' });
  }
  return due.length;
}

function readPost(b, { partial = false } = {}) {
  const out = {};
  const has = (k) => b[k] !== undefined;
  if (!partial || has('title')) out.title = v.line(b.title, 'Заголовок', { min: 3, max: 140, field: 'title' });
  if (!partial || has('body')) out.body = v.text(b.body, 'Текст', { min: 3, max: 10000, field: 'body' });
  if (!partial || has('category')) out.category = v.oneOf(b.category ?? 'news', 'Категория', NEWS_CATEGORIES, { field: 'category' });
  if (has('pinned')) out.pinned = b.pinned ? 1 : 0;
  if (has('important')) out.important = b.important ? 1 : 0;
  if (!partial || has('status')) out.status = v.oneOf(b.status ?? 'draft', 'Статус', ['draft', 'published'], { field: 'status' });
  if (has('publishAt')) {
    if (b.publishAt === null || b.publishAt === '') out.publish_at = null;
    else {
      const t = Date.parse(b.publishAt);
      if (!Number.isFinite(t)) throw bad('Некорректная дата публикации.', 'publishAt');
      out.publish_at = new Date(t).toISOString();
    }
  }
  return out;
}

/** Админская часть: /api/admin/news (право news.manage). */
export function newsAdminRoutes(ctx, { need }) {
  const { db, audit, hub } = ctx;
  const r = Router();
  r.use(need('news.manage'));
  const imageBody = express.raw({ type: () => true, limit: MAX_IMAGE + 1024 });

  const load = async (req) => {
    const id = parseInt(req.params.id, 10);
    const p = Number.isInteger(id) ? await db.get('SELECT * FROM news_posts WHERE id = ?', [id]) : null;
    if (!p) throw new HttpError(404, 'Публикация не найдена.');
    return p;
  };
  const adminShape = (p) => ({ ...shape(p), state: stateOf(p), status: p.status });
  const COLS = 'id, title, body, category, status, pinned, important, image_type, publish_at, notified_at, created_at, updated_at';

  r.get('/', ah(async (req, res) => {
    const rows = await db.all(`SELECT ${COLS} FROM news_posts ORDER BY pinned DESC, COALESCE(publish_at, created_at) DESC LIMIT 200`);
    res.json({ items: rows.map(adminShape), categories: NEWS_CATEGORIES });
  }));

  r.post('/', ah(async (req, res) => {
    const f = readPost(req.body || {});
    const now = nowIso();
    // Опубликованный пост без даты выходит сразу; с датой в будущем — запланирован
    if (f.status === 'published' && !f.publish_at) f.publish_at = now;
    const row = await db.get(
      `INSERT INTO news_posts (title, body, category, status, pinned, important, publish_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [f.title, f.body, f.category, f.status, f.pinned || 0, f.important || 0, f.publish_at ?? null, req.user.id, now, now]
    );
    await audit({ actor: req.user.id, event: 'news_create', target: row.id, ip: req.ip, next: { title: f.title, status: f.status, category: f.category } });
    await notifyDueNews(ctx);
    hub.emit([...hub.byUser.keys()], { t: 'news' });
    res.status(201).json({ post: adminShape(await db.get(`SELECT ${COLS} FROM news_posts WHERE id = ?`, [row.id])) });
  }));

  r.put('/:id', ah(async (req, res) => {
    const p = await load(req);
    const f = readPost(req.body || {}, { partial: true });
    if (f.status === 'published' && !f.publish_at && !p.publish_at) f.publish_at = nowIso();
    const keys = Object.keys(f);
    if (keys.length) {
      await db.run(`UPDATE news_posts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => f[k]), nowIso(), p.id]);
    }
    const old = {}; const next = {};
    for (const k of keys) { if (String(p[k]) !== String(f[k])) { old[k] = k === 'body' ? '…' : p[k]; next[k] = k === 'body' ? '…' : f[k]; } }
    await audit({ actor: req.user.id, event: 'news_update', target: p.id, ip: req.ip, old, next });
    await notifyDueNews(ctx);
    hub.emit([...hub.byUser.keys()], { t: 'news' });
    res.json({ post: adminShape(await db.get(`SELECT ${COLS} FROM news_posts WHERE id = ?`, [p.id])) });
  }));

  r.delete('/:id', ah(async (req, res) => {
    const p = await load(req);
    await db.run('DELETE FROM news_posts WHERE id = ?', [p.id]);
    await audit({ actor: req.user.id, event: 'news_delete', target: p.id, ip: req.ip, old: { title: p.title, status: p.status } });
    hub.emit([...hub.byUser.keys()], { t: 'news' });
    res.json({ ok: true });
  }));

  r.put('/:id/image', imageBody, ah(async (req, res) => {
    const p = await load(req);
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Файл не получен.');
    if (buf.length > MAX_IMAGE) throw bad('Изображение слишком большое (максимум 2 МБ).');
    const type = sniffImage(buf);
    if (!type) throw bad('Допустимы только изображения JPEG, PNG и WebP.');
    await db.run('UPDATE news_posts SET image = ?, image_type = ?, updated_at = ? WHERE id = ?', [buf, type, nowIso(), p.id]);
    await audit({ actor: req.user.id, event: 'news_image', target: p.id, ip: req.ip });
    res.json({ post: adminShape(await db.get(`SELECT ${COLS} FROM news_posts WHERE id = ?`, [p.id])) });
  }));

  r.delete('/:id/image', ah(async (req, res) => {
    const p = await load(req);
    await db.run('UPDATE news_posts SET image = NULL, image_type = NULL, updated_at = ? WHERE id = ?', [nowIso(), p.id]);
    await audit({ actor: req.user.id, event: 'news_image_removed', target: p.id, ip: req.ip });
    res.json({ ok: true });
  }));

  return r;
}

/** Пользовательская часть: официальный канал «GameVault News» и личные уведомления. */
export function newsRoutes(ctx) {
  const { db } = ctx;
  const r = Router();
  r.use(requireAuth);
  const COLS = 'p.id, p.title, p.body, p.category, p.status, p.pinned, p.important, p.image_type, p.publish_at, p.created_at, p.updated_at';
  const LIVE = `p.status = 'published' AND (p.publish_at IS NULL OR p.publish_at <= ?)`;

  r.get('/news', ah(async (req, res) => {
    const now = nowIso();
    const cat = NEWS_CATEGORIES.includes(req.query.category) ? req.query.category : null;
    const rows = await db.all(
      `SELECT ${COLS}, (SELECT 1 FROM news_reads r WHERE r.post_id = p.id AND r.user_id = ?) AS is_read
         FROM news_posts p WHERE ${LIVE} ${cat ? 'AND p.category = ?' : ''}
        ORDER BY p.pinned DESC, COALESCE(p.publish_at, p.created_at) DESC LIMIT 100`,
      cat ? [req.user.id, now, cat] : [req.user.id, now]
    );
    const unread = rows.filter((x) => !x.is_read).length;
    res.json({ channel: 'GameVault News', official: true, items: rows.map((p) => shape(p, { full: false, read: !!p.is_read })), unread, categories: NEWS_CATEGORIES });
  }));

  r.get('/news/unread-count', ah(async (req, res) => {
    const n = await db.get(
      `SELECT COUNT(*) AS n FROM news_posts p WHERE ${LIVE} AND NOT EXISTS (SELECT 1 FROM news_reads r WHERE r.post_id = p.id AND r.user_id = ?)`, [nowIso(), req.user.id]
    );
    res.json({ unread: Number(n.n) });
  }));

  r.post('/news/read-all', ah(async (req, res) => {
    await db.run(
      `INSERT INTO news_reads (user_id, post_id, read_at) SELECT ?, p.id, ? FROM news_posts p WHERE ${LIVE}
         AND NOT EXISTS (SELECT 1 FROM news_reads r WHERE r.post_id = p.id AND r.user_id = ?)`,
      [req.user.id, nowIso(), nowIso(), req.user.id]
    );
    res.json({ ok: true });
  }));

  const loadLive = async (req) => {
    const id = parseInt(req.params.id, 10);
    const p = Number.isInteger(id) ? await db.get(`SELECT ${COLS} FROM news_posts p WHERE p.id = ? AND ${LIVE}`, [id, nowIso()]) : null;
    if (!p) throw new HttpError(404, 'Публикация не найдена.');
    return p;
  };

  r.get('/news/:id', ah(async (req, res) => {
    const p = await loadLive(req);
    const read = !!(await db.get('SELECT 1 AS x FROM news_reads WHERE user_id = ? AND post_id = ?', [req.user.id, p.id]));
    res.json({ post: shape(p, { read }) });
  }));

  r.post('/news/:id/read', ah(async (req, res) => {
    const p = await loadLive(req);
    await db.run('INSERT INTO news_reads (user_id, post_id, read_at) VALUES (?, ?, ?) ON CONFLICT (user_id, post_id) DO NOTHING', [req.user.id, p.id, nowIso()]);
    res.json({ ok: true });
  }));

  r.delete('/news/:id/read', ah(async (req, res) => {
    const p = await loadLive(req);
    await db.run('DELETE FROM news_reads WHERE user_id = ? AND post_id = ?', [req.user.id, p.id]);
    res.json({ ok: true });
  }));

  r.get('/news/:id/image', ah(async (req, res) => {
    const p = await loadLive(req);
    const row = await db.get('SELECT image, image_type FROM news_posts WHERE id = ?', [p.id]);
    if (!row?.image) throw new HttpError(404, 'Нет изображения.');
    res.set({
      'Content-Type': row.image_type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.end(Buffer.from(row.image));
  }));

  // ---------- Личные уведомления ----------
  r.get('/notices', ah(async (req, res) => {
    const rows = await db.all('SELECT id, kind, data, created_at, read_at FROM notices WHERE user_id = ? ORDER BY id DESC LIMIT 50', [req.user.id]);
    res.json({
      items: rows.map((n) => { let data = {}; try { data = JSON.parse(n.data || '{}'); } catch { /* ignore */ } return { id: n.id, kind: n.kind, data, at: n.created_at, read: !!n.read_at }; }),
      unread: rows.filter((n) => !n.read_at).length,
    });
  }));

  r.post('/notices/read', ah(async (req, res) => {
    await db.run('UPDATE notices SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [nowIso(), req.user.id]);
    res.json({ ok: true });
  }));

  return r;
}
