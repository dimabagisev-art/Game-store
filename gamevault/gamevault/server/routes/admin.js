import { Router } from 'express';
import { HttpError, ah, bad, normSearch, nowIso, pageResult, parseJson, parsePaging, searchClauses, uniqueSlug } from '../util.js';
import * as v from '../validators.js';
import { requireAdmin } from '../auth.js';
import { STORES } from '../schema.js';

const SYSREQ_FIELDS = [
  ['os', 'ОС'],
  ['cpu', 'Процессор'],
  ['ram', 'Оперативная память'],
  ['gpu', 'Видеокарта'],
  ['storage', 'Место на диске'],
  ['notes', 'Примечание'],
];

function parseSysreq(obj, label) {
  const out = {};
  if (obj == null) return out;
  if (typeof obj !== 'object' || Array.isArray(obj)) throw bad(`Системные требования (${label}) заполнены неверно.`, 'sysreq');
  for (const [key, name] of SYSREQ_FIELDS) {
    const val = v.line(obj[key], `${name} (${label})`, { required: false, max: 160, field: 'sysreq' });
    if (val) out[key] = val;
  }
  return out;
}

export function adminRoutes({ db, cfg }) {
  const r = Router();
  r.use(requireAdmin);

  // ---------- Обзор ----------
  r.get(
    '/stats',
    ah(async (req, res) => {
      const s = await db.get(
        `SELECT CAST((SELECT COUNT(*) FROM users) AS INTEGER) AS users,
                CAST((SELECT COUNT(*) FROM publishers WHERE status = 'pending') AS INTEGER) AS pending,
                CAST((SELECT COUNT(*) FROM publishers WHERE status = 'approved') AS INTEGER) AS outlets,
                CAST((SELECT COUNT(*) FROM games) AS INTEGER) AS games,
                CAST((SELECT COUNT(*) FROM news) AS INTEGER) AS news,
                CAST((SELECT COUNT(*) FROM reviews) AS INTEGER) AS reviews`
      );
      res.json(s);
    })
  );

  // ---------- Заявки СМИ ----------
  r.get(
    '/publishers',
    ah(async (req, res) => {
      const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
      const rows = await db.all(
        `SELECT p.id, p.outlet_name, p.slug, p.website, p.description, p.status, p.reject_reason, p.created_at, p.reviewed_at,
                u.username, u.email, u.status AS user_status
         FROM publishers p JOIN users u ON u.id = p.user_id
         WHERE p.status = ? ORDER BY p.created_at DESC LIMIT 200`,
        [status]
      );
      res.json({
        items: rows.map((p) => ({
          id: p.id, outletName: p.outlet_name, slug: p.slug, website: p.website, description: p.description,
          status: p.status, rejectReason: p.reject_reason, createdAt: p.created_at, reviewedAt: p.reviewed_at,
          username: p.username, email: p.email, userStatus: p.user_status,
        })),
      });
    })
  );

  async function setPublisherStatus(req, res, status) {
    const id = parseInt(req.params.id, 10);
    const p = Number.isInteger(id) ? await db.get('SELECT id FROM publishers WHERE id = ?', [id]) : null;
    if (!p) throw new HttpError(404, 'Заявка не найдена.');
    let reason = null;
    if (status === 'rejected') reason = v.line(req.body?.reason, 'Причина', { min: 5, max: 300, field: 'reason' });
    await db.run('UPDATE publishers SET status = ?, reject_reason = ?, reviewed_at = ? WHERE id = ?', [status, reason, nowIso(), id]);
    res.json({ ok: true });
  }
  r.post('/publishers/:id/approve', ah((req, res) => setPublisherStatus(req, res, 'approved')));
  r.post('/publishers/:id/reject', ah((req, res) => setPublisherStatus(req, res, 'rejected')));

  // ---------- Пользователи ----------
  r.get(
    '/users',
    ah(async (req, res) => {
      const paging = parsePaging(req.query, { defLimit: 20, maxLimit: 50 });
      const where = [];
      const params = [];
      if (typeof req.query.q === 'string' && req.query.q.trim()) {
        const q = req.query.q.trim().toLowerCase().slice(0, 60).replace(/[\\%_]/g, (m) => '\\' + m);
        where.push(`(u.username_lc LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')`);
        params.push(`%${q}%`, `%${q}%`);
      }
      const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
      const total = (await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS n FROM users u ${whereSql}`, params)).n;
      const rows = await db.all(
        `SELECT u.id, u.username, u.email, u.role, u.status, u.created_at, u.last_login_at
         FROM users u ${whereSql} ORDER BY u.id DESC LIMIT ? OFFSET ?`,
        [...params, paging.limit, paging.offset]
      );
      res.json(
        pageResult(
          rows.map((u) => ({
            id: u.id, username: u.username, email: u.email, role: u.role, status: u.status,
            createdAt: u.created_at, lastLoginAt: u.last_login_at,
          })),
          total,
          paging
        )
      );
    })
  );

  async function setUserStatus(req, res, status) {
    const id = parseInt(req.params.id, 10);
    const u = Number.isInteger(id) ? await db.get('SELECT id, role FROM users WHERE id = ?', [id]) : null;
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    if (u.id === req.user.id) throw new HttpError(400, 'Нельзя заблокировать самого себя.');
    if (u.role === 'admin') throw new HttpError(400, 'Нельзя заблокировать администратора.');
    await db.run('UPDATE users SET status = ? WHERE id = ?', [status, id]);
    if (status === 'banned') await db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
    res.json({ ok: true });
  }
  r.post('/users/:id/ban', ah((req, res) => setUserStatus(req, res, 'banned')));
  r.post('/users/:id/unban', ah((req, res) => setUserStatus(req, res, 'active')));

  // ---------- Игры ----------
  async function parseGame(body) {
    const title = v.line(body.title, 'Название', { max: 120, field: 'title' });
    const developer = v.line(body.developer, 'Разработчик', { max: 100, field: 'developer' });
    const publisherName = v.line(body.publisherName, 'Издатель', { required: false, max: 100, field: 'publisherName' }) || null;
    let releaseDate = null;
    if (body.releaseDate) {
      if (typeof body.releaseDate !== 'string' || !v.isValidDate(body.releaseDate)) {
        throw bad('Дата выхода: формат ГГГГ-ММ-ДД.', 'releaseDate');
      }
      releaseDate = body.releaseDate;
    }
    const shortDesc = v.line(body.shortDesc, 'Краткое описание', { min: 10, max: 220, field: 'shortDesc' });
    const description = v.text(body.description, 'Описание', { min: 30, max: 8000, field: 'description' });
    const coverUrl = v.httpsUrl(body.coverUrl, 'Обложка', { required: false, field: 'coverUrl', allowLocalArt: true });

    const shots = Array.isArray(body.screenshots) ? body.screenshots : [];
    if (shots.length > 12) throw bad('Скриншотов может быть не больше 12.', 'screenshots');
    const screenshots = shots.filter((s) => s && String(s).trim()).map((s) => v.httpsUrl(s, 'Скриншот', { field: 'screenshots', allowLocalArt: true }));

    const genreSlugs = Array.isArray(body.genres) ? [...new Set(body.genres.map(String))] : [];
    if (genreSlugs.length < 1 || genreSlugs.length > 5) throw bad('Выберите от 1 до 5 жанров.', 'genres');

    const pl = body.platforms || {};
    const platforms = { windows: !!pl.windows, mac: !!pl.mac, linux: !!pl.linux };
    if (!platforms.windows && !platforms.mac && !platforms.linux) throw bad('Отметьте хотя бы одну платформу.', 'platforms');

    const rawLinks = Array.isArray(body.links) ? body.links.filter((l) => l && (l.url || '').toString().trim()) : [];
    if (rawLinks.length > 10) throw bad('Ссылок на магазины может быть не больше 10.', 'links');
    const links = rawLinks.map((l) => ({ store: String(l.store), url: v.storeLink(String(l.store), l.url) }));

    const sysreq = { min: parseSysreq(body.sysreq?.min, 'минимальные'), rec: parseSysreq(body.sysreq?.rec, 'рекомендуемые') };

    const safetyStatus = v.oneOf(body.safetyStatus || 'unchecked', 'Метка безопасности', ['verified', 'unchecked', 'warning'], { field: 'safetyStatus' });
    const safetyNote = v.line(body.safetyNote, 'Комментарий к метке', { required: false, max: 300, field: 'safetyNote' }) || null;
    if (safetyStatus === 'warning' && !safetyNote) throw bad('Для метки «Внимание» укажите причину.', 'safetyNote');

    return { title, developer, publisherName, releaseDate, shortDesc, description, coverUrl, screenshots, genreSlugs, platforms, links, sysreq, safetyStatus, safetyNote };
  }

  async function genreIds(t, slugs) {
    const rows = await t.all(`SELECT id, slug FROM genres WHERE slug IN (${slugs.map(() => '?').join(',')})`, slugs);
    if (rows.length !== slugs.length) throw bad('Выбран несуществующий жанр.', 'genres');
    return rows.map((x) => x.id);
  }

  const searchTextOf = (g) => normSearch(`${g.title} ${g.developer} ${g.publisherName || ''} ${g.shortDesc}`);

  r.get(
    '/games/:id',
    ah(async (req, res) => {
      const id = parseInt(req.params.id, 10);
      const g = Number.isInteger(id) ? await db.get('SELECT * FROM games WHERE id = ?', [id]) : null;
      if (!g) throw new HttpError(404, 'Игра не найдена.');
      const genres = await db.all('SELECT ge.slug FROM game_genres gg JOIN genres ge ON ge.id = gg.genre_id WHERE gg.game_id = ?', [id]);
      const links = await db.all('SELECT store, url FROM game_links WHERE game_id = ? ORDER BY sort_order, id', [id]);
      res.json({
        id: g.id, slug: g.slug, title: g.title, developer: g.developer, publisherName: g.publisher_name || '',
        releaseDate: g.release_date || '', shortDesc: g.short_desc, description: g.description, coverUrl: g.cover_url || '',
        screenshots: parseJson(g.screenshots, []), genres: genres.map((x) => x.slug),
        platforms: { windows: !!g.on_windows, mac: !!g.on_mac, linux: !!g.on_linux },
        links: links.filter((l) => STORES[l.store]),
        sysreq: { min: parseJson(g.sysreq_min, {}), rec: parseJson(g.sysreq_rec, {}) },
        safetyStatus: g.safety_status, safetyNote: g.safety_note || '',
      });
    })
  );

  r.get(
    '/games',
    ah(async (req, res) => {
      const paging = parsePaging(req.query, { defLimit: 20, maxLimit: 50 });
      const where = [];
      const params = [];
      if (typeof req.query.q === 'string' && req.query.q.trim()) {
        const s = searchClauses('g.search_text', req.query.q);
        where.push(...s.sql);
        params.push(...s.params);
      }
      const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
      const total = (await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS n FROM games g ${whereSql}`, params)).n;
      const rows = await db.all(
        `SELECT g.id, g.slug, g.title, g.developer, g.release_date, g.safety_status FROM games g ${whereSql}
         ORDER BY g.id DESC LIMIT ? OFFSET ?`,
        [...params, paging.limit, paging.offset]
      );
      res.json(pageResult(rows.map((g) => ({ id: g.id, slug: g.slug, title: g.title, developer: g.developer, releaseDate: g.release_date, safety: g.safety_status })), total, paging));
    })
  );

  async function writeGameRelations(t, id, g) {
    await t.run('DELETE FROM game_genres WHERE game_id = ?', [id]);
    for (const gid of await genreIds(t, g.genreSlugs)) await t.run('INSERT INTO game_genres (game_id, genre_id) VALUES (?, ?)', [id, gid]);
    await t.run('DELETE FROM game_links WHERE game_id = ?', [id]);
    let i = 0;
    for (const l of g.links) await t.run('INSERT INTO game_links (game_id, store, url, sort_order) VALUES (?, ?, ?, ?)', [id, l.store, l.url, i++]);
  }

  r.post(
    '/games',
    ah(async (req, res) => {
      const g = await parseGame(req.body || {});
      const slug = await uniqueSlug(db, 'games', g.title);
      const now = nowIso();
      const id = await db.tx(async (t) => {
        const row = await t.get(
          `INSERT INTO games (slug, title, title_lc, developer, publisher_name, release_date, release_year, short_desc, description,
                              cover_url, screenshots, sysreq_min, sysreq_rec, on_windows, on_mac, on_linux,
                              safety_status, safety_note, safety_checked_at, search_text, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          [
            slug, g.title, normSearch(g.title), g.developer, g.publisherName, g.releaseDate,
            g.releaseDate ? Number(g.releaseDate.slice(0, 4)) : null, g.shortDesc, g.description, g.coverUrl,
            JSON.stringify(g.screenshots), JSON.stringify(g.sysreq.min), JSON.stringify(g.sysreq.rec),
            g.platforms.windows, g.platforms.mac, g.platforms.linux, g.safetyStatus, g.safetyNote,
            g.safetyStatus === 'unchecked' ? null : now, searchTextOf(g), now, now,
          ]
        );
        await writeGameRelations(t, row.id, g);
        return row.id;
      });
      res.status(201).json({ id, slug });
    })
  );

  r.put(
    '/games/:id',
    ah(async (req, res) => {
      const id = parseInt(req.params.id, 10);
      const existing = Number.isInteger(id) ? await db.get('SELECT id, slug, safety_status, safety_checked_at FROM games WHERE id = ?', [id]) : null;
      if (!existing) throw new HttpError(404, 'Игра не найдена.');
      const g = await parseGame(req.body || {});
      const now = nowIso();
      const checkedAt = g.safetyStatus === 'unchecked' ? null : g.safetyStatus !== existing.safety_status || !existing.safety_checked_at ? now : existing.safety_checked_at;
      await db.tx(async (t) => {
        await t.run(
          `UPDATE games SET title = ?, title_lc = ?, developer = ?, publisher_name = ?, release_date = ?, release_year = ?,
                  short_desc = ?, description = ?, cover_url = ?, screenshots = ?, sysreq_min = ?, sysreq_rec = ?,
                  on_windows = ?, on_mac = ?, on_linux = ?, safety_status = ?, safety_note = ?, safety_checked_at = ?,
                  search_text = ?, updated_at = ? WHERE id = ?`,
          [
            g.title, normSearch(g.title), g.developer, g.publisherName, g.releaseDate,
            g.releaseDate ? Number(g.releaseDate.slice(0, 4)) : null, g.shortDesc, g.description, g.coverUrl,
            JSON.stringify(g.screenshots), JSON.stringify(g.sysreq.min), JSON.stringify(g.sysreq.rec),
            g.platforms.windows, g.platforms.mac, g.platforms.linux, g.safetyStatus, g.safetyNote, checkedAt,
            searchTextOf(g), now, id,
          ]
        );
        await writeGameRelations(t, id, g);
      });
      res.json({ id, slug: existing.slug });
    })
  );

  r.delete(
    '/games/:id',
    ah(async (req, res) => {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) throw new HttpError(404, 'Игра не найдена.');
      const { changes } = await db.run('DELETE FROM games WHERE id = ?', [id]);
      if (!changes) throw new HttpError(404, 'Игра не найдена.');
      res.json({ ok: true });
    })
  );

  // ---------- Модерация новостей и отзывов ----------
  r.get(
    '/news',
    ah(async (req, res) => {
      const paging = parsePaging(req.query, { defLimit: 20, maxLimit: 50 });
      const total = (await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM news')).n;
      const rows = await db.all(
        `SELECT n.id, n.slug, n.title, n.status, n.created_at, n.published_at, u.username, p.outlet_name
         FROM news n LEFT JOIN users u ON u.id = n.author_id LEFT JOIN publishers p ON p.id = n.publisher_id
         ORDER BY n.created_at DESC LIMIT ? OFFSET ?`,
        [paging.limit, paging.offset]
      );
      res.json(pageResult(rows.map((n) => ({ id: n.id, slug: n.slug, title: n.title, status: n.status, createdAt: n.created_at, author: n.username, outlet: n.outlet_name })), total, paging));
    })
  );

  r.get(
    '/reviews',
    ah(async (req, res) => {
      const paging = parsePaging(req.query, { defLimit: 20, maxLimit: 50 });
      const total = (await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM reviews')).n;
      const rows = await db.all(
        `SELECT r.id, r.rating, r.body, r.created_at, u.username, g.title AS game_title, g.slug AS game_slug
         FROM reviews r JOIN users u ON u.id = r.user_id JOIN games g ON g.id = r.game_id
         ORDER BY r.created_at DESC LIMIT ? OFFSET ?`,
        [paging.limit, paging.offset]
      );
      res.json(pageResult(rows.map((x) => ({ id: x.id, rating: x.rating, body: x.body, createdAt: x.created_at, author: x.username, gameTitle: x.game_title, gameSlug: x.game_slug })), total, paging));
    })
  );

  return r;
}
