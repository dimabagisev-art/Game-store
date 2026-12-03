import { Router } from 'express';
import { HttpError, ah, bad, normSearch, nowIso, uniqueSlug } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requirePublisher } from '../auth.js';

/** Публикации СМИ: создание, редактирование, удаление. Администратор может править любые. */
export function publisherRoutes({ db, cfg }) {
  const r = Router();
  const writeLimit = limiter(cfg.limits.write, 'Слишком много действий за короткое время. Попробуйте позже.');
  r.use(requirePublisher);

  async function parseNews(body, t = db) {
    const title = v.line(body.title, 'Заголовок', { min: 5, max: 140, field: 'title' });
    const summary = v.text(body.summary, 'Краткое описание', { min: 20, max: 280, field: 'summary' });
    const text = v.text(body.body, 'Текст новости', { min: 100, max: 20000, field: 'body' });
    const coverUrl = v.httpsUrl(body.coverUrl, 'Обложка', { required: false, field: 'coverUrl' });
    const sourceUrl = v.httpsUrl(body.sourceUrl, 'Ссылка на источник', { required: false, field: 'sourceUrl' });
    const status = v.oneOf(body.status || 'draft', 'Статус', ['draft', 'published'], { field: 'status' });
    let gameId = null;
    if (body.gameSlug) {
      if (typeof body.gameSlug !== 'string') throw bad('Игра выбрана неверно.', 'gameSlug');
      const g = await t.get('SELECT id FROM games WHERE slug = ?', [body.gameSlug]);
      if (!g) throw bad('Выбранная игра не найдена в каталоге.', 'gameSlug');
      gameId = g.id;
    }
    return { title, summary, text, coverUrl, sourceUrl, status, gameId };
  }

  const searchText = (n) => normSearch(`${n.title} ${n.summary}`);

  const mapRow = (n) => ({
    id: n.id,
    slug: n.slug,
    title: n.title,
    summary: n.summary,
    body: n.body,
    coverUrl: n.cover_url,
    sourceUrl: n.source_url,
    gameSlug: n.game_slug || null,
    status: n.status,
    createdAt: n.created_at,
    updatedAt: n.updated_at,
    publishedAt: n.published_at,
  });

  const SELECT = `SELECT n.*, g.slug AS game_slug FROM news n LEFT JOIN games g ON g.id = n.game_id`;

  r.get(
    '/news',
    ah(async (req, res) => {
      const rows = await db.all(`${SELECT} WHERE n.author_id = ? ORDER BY n.created_at DESC LIMIT 200`, [req.user.id]);
      res.json({ items: rows.map(mapRow) });
    })
  );

  r.get(
    '/news/:id',
    ah(async (req, res) => {
      const row = await findOwned(req);
      res.json(mapRow(row));
    })
  );

  async function findOwned(req) {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw new HttpError(404, 'Новость не найдена.');
    const row = await db.get(`${SELECT} WHERE n.id = ?`, [id]);
    if (!row) throw new HttpError(404, 'Новость не найдена.');
    if (row.author_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Недостаточно прав.');
    return row;
  }

  r.post(
    '/news',
    writeLimit,
    ah(async (req, res) => {
      const n = await parseNews(req.body || {});
      const slug = await uniqueSlug(db, 'news', n.title);
      const now = nowIso();
      const row = await db.get(
        `INSERT INTO news (slug, title, summary, body, cover_url, source_url, game_id, author_id, publisher_id,
                           status, search_text, created_at, updated_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, slug`,
        [
          slug, n.title, n.summary, n.text, n.coverUrl, n.sourceUrl, n.gameId, req.user.id, req.user.pub_id || null,
          n.status, searchText(n), now, now, n.status === 'published' ? now : null,
        ]
      );
      res.status(201).json({ id: row.id, slug: row.slug });
    })
  );

  r.put(
    '/news/:id',
    writeLimit,
    ah(async (req, res) => {
      const existing = await findOwned(req);
      const n = await parseNews(req.body || {});
      const now = nowIso();
      const publishedAt = existing.published_at || (n.status === 'published' ? now : null);
      await db.run(
        `UPDATE news SET title = ?, summary = ?, body = ?, cover_url = ?, source_url = ?, game_id = ?, status = ?,
                search_text = ?, updated_at = ?, published_at = ? WHERE id = ?`,
        [n.title, n.summary, n.text, n.coverUrl, n.sourceUrl, n.gameId, n.status, searchText(n), now, publishedAt, existing.id]
      );
      res.json({ id: existing.id, slug: existing.slug });
    })
  );

  r.delete(
    '/news/:id',
    ah(async (req, res) => {
      const existing = await findOwned(req);
      await db.run('DELETE FROM news WHERE id = ?', [existing.id]);
      res.json({ ok: true });
    })
  );

  return r;
}
