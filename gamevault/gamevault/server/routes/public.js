import { Router } from 'express';
import { STORES } from '../schema.js';
import { HttpError, ah, bad, normSearch, nowIso, pageResult, parseJson, parsePaging, searchClauses } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';

export const artCover = (slug) => `/art/game/${slug}/cover.svg`;

// Общая часть запроса: игра + агрегат отзывов
const GAME_FROM = `
  FROM games g
  LEFT JOIN (
    SELECT game_id, CAST(COUNT(*) AS INTEGER) AS rcnt, CAST(SUM(rating) AS INTEGER) AS rsum
    FROM reviews GROUP BY game_id
  ) rs ON rs.game_id = g.id`;

const GAME_COLS = `
  g.id, g.slug, g.title, g.developer, g.publisher_name, g.release_date, g.short_desc, g.cover_url,
  g.on_windows, g.on_mac, g.on_linux, g.safety_status,
  COALESCE(rs.rcnt, 0) AS rating_count, COALESCE(rs.rsum, 0) AS rating_sum`;

const SORTS = {
  new: 'g.release_date DESC NULLS LAST, g.id DESC',
  added: 'g.id DESC',
  rating: '(rs.rsum * 1.0 / rs.rcnt) DESC NULLS LAST, rs.rcnt DESC NULLS LAST, g.id DESC',
  reviews: 'rs.rcnt DESC NULLS LAST, g.id DESC',
  title: 'g.title_lc ASC, g.id ASC',
};

const avg = (sum, cnt) => (cnt > 0 ? Math.round((sum / cnt) * 10) / 10 : null);

function gameCard(row, genres = []) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    developer: row.developer,
    releaseDate: row.release_date,
    shortDesc: row.short_desc,
    coverUrl: row.cover_url || artCover(row.slug),
    platforms: { windows: !!row.on_windows, mac: !!row.on_mac, linux: !!row.on_linux },
    safety: row.safety_status,
    rating: avg(row.rating_sum, row.rating_count),
    ratingCount: row.rating_count,
    genres,
  };
}

async function genresFor(db, ids) {
  const map = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  const rows = await db.all(
    `SELECT gg.game_id, ge.slug, ge.name FROM game_genres gg JOIN genres ge ON ge.id = gg.genre_id
     WHERE gg.game_id IN (${ids.map(() => '?').join(',')}) ORDER BY ge.name`,
    ids
  );
  for (const r of rows) map.get(r.game_id).push({ slug: r.slug, name: r.name });
  return map;
}

async function cardsFromRows(db, rows) {
  const gm = await genresFor(db, rows.map((r) => r.id));
  return rows.map((r) => gameCard(r, gm.get(r.id)));
}

// Условие видимости новостей: опубликовано, и издание (если есть) подтверждено
const NEWS_VISIBLE = `n.status = 'published' AND (n.publisher_id IS NULL OR p.status = 'approved')`;
const NEWS_FROM = `
  FROM news n
  LEFT JOIN games g ON g.id = n.game_id
  LEFT JOIN publishers p ON p.id = n.publisher_id`;
const NEWS_COLS = `
  n.id, n.slug, n.title, n.summary, n.cover_url, n.published_at, n.game_id,
  g.slug AS game_slug, g.title AS game_title, p.outlet_name, p.slug AS pub_slug`;

export const newsCard = (r, siteName) => ({
  id: r.id,
  slug: r.slug,
  title: r.title,
  summary: r.summary,
  coverUrl: r.cover_url || null,
  publishedAt: r.published_at,
  game: r.game_slug ? { slug: r.game_slug, title: r.game_title } : null,
  outlet: r.outlet_name ? { name: r.outlet_name, slug: r.pub_slug } : { name: `Редакция ${siteName}`, slug: null },
});

export function publicRoutes({ db, cfg }) {
  const r = Router();
  const writeLimit = limiter(cfg.limits.write, 'Слишком много действий за короткое время. Попробуйте позже.');

  // ---------- Справочники для фильтров ----------
  r.get(
    '/facets',
    ah(async (req, res) => {
      const genres = await db.all(
        `SELECT ge.slug, ge.name, CAST(COUNT(gg.game_id) AS INTEGER) AS n
         FROM genres ge LEFT JOIN game_genres gg ON gg.genre_id = ge.id
         GROUP BY ge.id, ge.slug, ge.name ORDER BY ge.name`
      );
      const stores = await db.all(
        `SELECT store, CAST(COUNT(DISTINCT game_id) AS INTEGER) AS n FROM game_links GROUP BY store`
      );
      const years = await db.all(
        `SELECT release_year AS y FROM games WHERE release_year IS NOT NULL GROUP BY release_year ORDER BY release_year DESC`
      );
      res.set('Cache-Control', 'public, max-age=60');
      res.json({
        genres: genres.map((g) => ({ slug: g.slug, name: g.name, count: g.n })),
        stores: stores
          .filter((s) => STORES[s.store])
          .map((s) => ({ key: s.store, label: STORES[s.store].label, count: s.n })),
        years: years.map((y) => y.y),
      });
    })
  );

  // ---------- Игры ----------
  r.get(
    '/games',
    ah(async (req, res) => {
      const paging = parsePaging(req.query, { defLimit: 12, maxLimit: 48 });
      const where = [];
      const params = [];

      if (typeof req.query.q === 'string' && req.query.q.trim()) {
        const s = searchClauses('g.search_text', req.query.q);
        where.push(...s.sql);
        params.push(...s.params);
      }
      if (typeof req.query.genre === 'string' && req.query.genre) {
        const slugs = req.query.genre.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10);
        if (slugs.length) {
          where.push(
            `EXISTS (SELECT 1 FROM game_genres gg JOIN genres ge ON ge.id = gg.genre_id
                     WHERE gg.game_id = g.id AND ge.slug IN (${slugs.map(() => '?').join(',')}))`
          );
          params.push(...slugs);
        }
      }
      const platform = { windows: 'on_windows', mac: 'on_mac', linux: 'on_linux' }[req.query.platform];
      if (platform) where.push(`g.${platform} = 1`);
      if (typeof req.query.store === 'string' && STORES[req.query.store]) {
        where.push('EXISTS (SELECT 1 FROM game_links l WHERE l.game_id = g.id AND l.store = ?)');
        params.push(req.query.store);
      }
      if (req.query.safe === '1') where.push(`g.safety_status = 'verified'`);
      const minRating = parseInt(req.query.rating, 10);
      if (minRating >= 1 && minRating <= 5) {
        where.push('(rs.rsum * 1.0 / rs.rcnt) >= ?');
        params.push(minRating);
      }
      const year = parseInt(req.query.year, 10);
      if (year >= 1970 && year <= 2100) {
        where.push('g.release_year = ?');
        params.push(year);
      }

      const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
      const order = SORTS[req.query.sort] || SORTS.new;
      const total = (await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS n ${GAME_FROM} ${whereSql}`, params)).n;
      const rows = await db.all(
        `SELECT ${GAME_COLS} ${GAME_FROM} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
        [...params, paging.limit, paging.offset]
      );
      res.json(pageResult(await cardsFromRows(db, rows), total, paging));
    })
  );

  // Короткий список для выпадающих списков в редакторе новостей
  r.get(
    '/games-lookup',
    ah(async (req, res) => {
      const rows = await db.all('SELECT slug, title FROM games ORDER BY title_lc LIMIT 2000');
      res.json({ items: rows });
    })
  );

  r.get(
    '/games/:slug',
    ah(async (req, res) => {
      const g = await db.get('SELECT g.* FROM games g WHERE g.slug = ?', [req.params.slug]);
      if (!g) throw new HttpError(404, 'Игра не найдена.');

      const genres = (await genresFor(db, [g.id])).get(g.id);
      const links = await db.all('SELECT store, url FROM game_links WHERE game_id = ? ORDER BY sort_order, id', [g.id]);
      const dist = await db.all(
        'SELECT rating, CAST(COUNT(*) AS INTEGER) AS n FROM reviews WHERE game_id = ? GROUP BY rating',
        [g.id]
      );
      const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      let sum = 0;
      let cnt = 0;
      for (const d of dist) {
        distribution[d.rating] = d.n;
        sum += d.rating * d.n;
        cnt += d.n;
      }

      const newsRows = await db.all(
        `SELECT ${NEWS_COLS} ${NEWS_FROM} WHERE ${NEWS_VISIBLE} AND n.game_id = ?
         ORDER BY n.published_at DESC, n.id DESC LIMIT 4`,
        [g.id]
      );

      let similar = [];
      if (genres.length) {
        const ids = (await db.all('SELECT genre_id FROM game_genres WHERE game_id = ?', [g.id])).map((x) => x.genre_id);
        const simRows = await db.all(
          `SELECT ${GAME_COLS} ${GAME_FROM}
           WHERE g.id != ? AND EXISTS (SELECT 1 FROM game_genres gg WHERE gg.game_id = g.id AND gg.genre_id IN (${ids.map(() => '?').join(',')}))
           ORDER BY g.release_date DESC NULLS LAST, g.id DESC LIMIT 4`,
          [g.id, ...ids]
        );
        similar = await cardsFromRows(db, simRows);
      }

      let myReview = null;
      if (req.user) {
        const mine = await db.get('SELECT id, rating, body FROM reviews WHERE game_id = ? AND user_id = ?', [g.id, req.user.id]);
        if (mine) myReview = { id: mine.id, rating: mine.rating, body: mine.body };
      }

      res.json({
        id: g.id,
        slug: g.slug,
        title: g.title,
        developer: g.developer,
        publisherName: g.publisher_name,
        releaseDate: g.release_date,
        shortDesc: g.short_desc,
        description: g.description,
        coverUrl: g.cover_url || artCover(g.slug),
        screenshots: parseJson(g.screenshots, []),
        sysreq: { min: parseJson(g.sysreq_min, {}), rec: parseJson(g.sysreq_rec, {}) },
        platforms: { windows: !!g.on_windows, mac: !!g.on_mac, linux: !!g.on_linux },
        safety: { status: g.safety_status, note: g.safety_note, checkedAt: g.safety_checked_at },
        genres,
        links: links
          .filter((l) => STORES[l.store])
          .map((l) => ({ store: l.store, label: STORES[l.store].label, url: l.url })),
        rating: { average: cnt ? Math.round((sum / cnt) * 10) / 10 : null, count: cnt, distribution },
        news: newsRows.map((n) => newsCard(n, cfg.siteName)),
        similar,
        myReview,
      });
    })
  );

  // ---------- Отзывы ----------
  r.get(
    '/games/:slug/reviews',
    ah(async (req, res) => {
      const g = await db.get('SELECT id FROM games WHERE slug = ?', [req.params.slug]);
      if (!g) throw new HttpError(404, 'Игра не найдена.');
      const paging = parsePaging(req.query, { defLimit: 10, maxLimit: 30 });
      const order = { high: 'r.rating DESC, r.created_at DESC', low: 'r.rating ASC, r.created_at DESC' }[req.query.sort] || 'r.created_at DESC';
      const total = (await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM reviews WHERE game_id = ?', [g.id])).n;
      const rows = await db.all(
        `SELECT r.id, r.user_id, r.rating, r.body, r.created_at, r.updated_at, u.username
         FROM reviews r JOIN users u ON u.id = r.user_id
         WHERE r.game_id = ? ORDER BY ${order} LIMIT ? OFFSET ?`,
        [g.id, paging.limit, paging.offset]
      );
      const items = rows.map((x) => ({
        id: x.id,
        rating: x.rating,
        body: x.body,
        author: x.username,
        createdAt: x.created_at,
        edited: x.updated_at !== x.created_at,
        mine: !!req.user && req.user.id === x.user_id,
      }));
      res.json(pageResult(items, total, paging));
    })
  );

  r.post(
    '/games/:slug/reviews',
    requireAuth,
    writeLimit,
    ah(async (req, res) => {
      const g = await db.get('SELECT id FROM games WHERE slug = ?', [req.params.slug]);
      if (!g) throw new HttpError(404, 'Игра не найдена.');
      const body = req.body || {};
      const rating = v.int(body.rating, 'Оценка', { min: 1, max: 5, field: 'rating' });
      const textBody = v.text(body.body, 'Отзыв', { min: 10, max: 2000, field: 'body' });
      if (v.containsLink(textBody)) throw bad('В отзывах нельзя оставлять ссылки и контакты.', 'body');
      const now = nowIso();
      const row = await db.get(
        `INSERT INTO reviews (game_id, user_id, rating, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (game_id, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = excluded.updated_at
         RETURNING id`,
        [g.id, req.user.id, rating, textBody, now, now]
      );
      res.status(201).json({ id: row.id, rating, body: textBody });
    })
  );

  r.delete(
    '/reviews/:id',
    requireAuth,
    ah(async (req, res) => {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) throw new HttpError(404, 'Отзыв не найден.');
      const rev = await db.get('SELECT id, user_id FROM reviews WHERE id = ?', [id]);
      if (!rev) throw new HttpError(404, 'Отзыв не найден.');
      if (rev.user_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Недостаточно прав.');
      await db.run('DELETE FROM reviews WHERE id = ?', [id]);
      res.json({ ok: true });
    })
  );

  // ---------- Новости ----------
  r.get(
    '/news',
    ah(async (req, res) => {
      const paging = parsePaging(req.query, { defLimit: 9, maxLimit: 30 });
      const where = [NEWS_VISIBLE];
      const params = [];
      if (typeof req.query.q === 'string' && req.query.q.trim()) {
        const s = searchClauses('n.search_text', req.query.q);
        where.push(...s.sql);
        params.push(...s.params);
      }
      if (typeof req.query.game === 'string' && req.query.game) {
        where.push('g.slug = ?');
        params.push(req.query.game);
      }
      if (typeof req.query.outlet === 'string' && req.query.outlet) {
        where.push('p.slug = ?');
        params.push(req.query.outlet);
      }
      const whereSql = 'WHERE ' + where.join(' AND ');
      const total = (await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS n ${NEWS_FROM} ${whereSql}`, params)).n;
      const rows = await db.all(
        `SELECT ${NEWS_COLS} ${NEWS_FROM} ${whereSql} ORDER BY n.published_at DESC, n.id DESC LIMIT ? OFFSET ?`,
        [...params, paging.limit, paging.offset]
      );
      res.json(pageResult(rows.map((x) => newsCard(x, cfg.siteName)), total, paging));
    })
  );

  r.get(
    '/news/:slug',
    ah(async (req, res) => {
      const n = await db.get(
        `SELECT ${NEWS_COLS}, n.body, n.source_url, n.updated_at, p.website AS pub_website, p.description AS pub_about
         ${NEWS_FROM} WHERE ${NEWS_VISIBLE} AND n.slug = ?`,
        [req.params.slug]
      );
      if (!n) throw new HttpError(404, 'Новость не найдена.');
      const card = newsCard(n, cfg.siteName);
      const more = await db.all(
        `SELECT ${NEWS_COLS} ${NEWS_FROM} WHERE ${NEWS_VISIBLE} AND n.id != ?
         ORDER BY n.published_at DESC, n.id DESC LIMIT 3`,
        [n.id]
      );
      res.json({
        ...card,
        body: n.body,
        sourceUrl: n.source_url,
        updatedAt: n.updated_at,
        outlet: { ...card.outlet, website: n.pub_website || null, about: n.pub_about || null },
        more: more.map((x) => newsCard(x, cfg.siteName)),
      });
    })
  );

  // ---------- Быстрый поиск (подсказки) ----------
  r.get(
    '/search',
    ah(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      if (normSearch(q).length < 2) return res.json({ games: [], news: [] });
      const gs = searchClauses('g.search_text', q);
      const gameRows = await db.all(
        `SELECT ${GAME_COLS} ${GAME_FROM} WHERE ${gs.sql.join(' AND ')} ORDER BY g.title_lc LIMIT 5`,
        gs.params
      );
      const ns = searchClauses('n.search_text', q);
      const newsRows = await db.all(
        `SELECT ${NEWS_COLS} ${NEWS_FROM} WHERE ${NEWS_VISIBLE} AND ${ns.sql.join(' AND ')}
         ORDER BY n.published_at DESC LIMIT 5`,
        ns.params
      );
      res.json({
        games: gameRows.map((x) => ({ slug: x.slug, title: x.title, developer: x.developer, coverUrl: x.cover_url || artCover(x.slug) })),
        news: newsRows.map((x) => ({ slug: x.slug, title: x.title, publishedAt: x.published_at })),
      });
    })
  );

  // ---------- Главная ----------
  r.get(
    '/home',
    ah(async (req, res) => {
      const newGames = await db.all(
        `SELECT ${GAME_COLS} ${GAME_FROM} ORDER BY ${SORTS.new} LIMIT 8`
      );
      const topGames = await db.all(
        `SELECT ${GAME_COLS} ${GAME_FROM} WHERE rs.rcnt > 0 ORDER BY ${SORTS.rating} LIMIT 4`
      );
      const newsRows = await db.all(
        `SELECT ${NEWS_COLS} ${NEWS_FROM} WHERE ${NEWS_VISIBLE} ORDER BY n.published_at DESC, n.id DESC LIMIT 6`
      );
      const counts = await db.get(
        `SELECT CAST((SELECT COUNT(*) FROM games) AS INTEGER) AS games,
                CAST((SELECT COUNT(*) FROM reviews) AS INTEGER) AS reviews,
                CAST((SELECT COUNT(*) FROM publishers WHERE status = 'approved') AS INTEGER) AS outlets`
      );
      const newsTotal = (
        await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS n ${NEWS_FROM} WHERE ${NEWS_VISIBLE}`)
      ).n;
      res.json({
        newGames: await cardsFromRows(db, newGames),
        topGames: await cardsFromRows(db, topGames),
        news: newsRows.map((x) => newsCard(x, cfg.siteName)),
        stats: { games: counts.games, reviews: counts.reviews, outlets: counts.outlets, news: newsTotal },
      });
    })
  );

  return r;
}

export { NEWS_VISIBLE, NEWS_FROM, NEWS_COLS };
