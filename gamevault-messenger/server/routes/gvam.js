import express, { Router } from 'express';
import crypto from 'node:crypto';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';
import { sniffImage } from './users.js';
import { RARITIES as GIFT_RARITIES } from '../economy.js';
import { GEN_OPTIONS } from '../imagegen.js';

const MAX_IMG = 600 * 1024;
const int = (x, label = 'Параметр') => { const n = Number(x); if (!Number.isInteger(n) || n <= 0) throw bad(`${label} указан неверно.`); return n; };

/** Пользовательская часть: GVAM, курс, обмен, защита кошелька, NFT и рынок, Gift Studio (для сотрудников). */
export function gvamRoutes(ctx) {
  const { db, cfg, gvam, nft, walletsec, economy, imagegen, rbac, usernames } = ctx;
  const r = Router();
  r.use(requireAuth);
  const money = limiter({ windowMs: 60_000, limit: 40 }, 'Слишком много операций. Подождите минуту.', { perUser: true });
  const pinLim = limiter({ windowMs: 60_000, limit: 20 }, 'Слишком много попыток. Подождите минуту.', { perUser: true });
  const need = rbac.require;
  const imgBody = express.raw({ type: () => true, limit: MAX_IMG + 1024 });

  // ----- кошелёк GVAM -----
  r.get('/gvam/wallet', ah(async (req, res) => {
    await economy.ensureWelcome(req.user.id);
    const [g, c, rate, sec, s] = await Promise.all([gvam.balanceOf(req.user.id), economy.balanceOf(req.user.id), gvam.rateInfo('24h'), walletsec.status(req.user.id), gvam.settings()]);
    res.json({ gvam: g, gvc: c, rate: { value: rate.rate, change: rate.change, changePct: rate.changePct }, security: sec, exchange: { enabled: !!s.exchange_enabled && !!s.enabled && !s.paused, feeBp: s.fee_exchange_bp, dailyMax: s.exchange_daily_max }, market: { enabled: !!s.market_enabled && !!s.enabled && !s.paused, feeBp: s.fee_market_bp }, paused: !!s.paused, userId: req.user.id });
  }));
  r.get('/gvam/transactions', ah(async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const w = ['user_id = ?'], p = [req.user.id];
    const before = req.query.before; if (typeof before === 'string' && before) { w.push('created_at < ?'); p.push(before); }
    if (typeof req.query.kind === 'string' && /^[a-z_]{2,30}$/.test(req.query.kind)) { w.push('kind = ?'); p.push(req.query.kind); }
    if (typeof req.query.q === 'string' && req.query.q.trim()) { w.push(`(kind LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR ref_id LIKE ? ESCAPE '\\')`); const l = '%' + req.query.q.trim().slice(0, 40).replace(/[\\%_]/g, (m) => '\\' + m) + '%'; p.push(l, l, l); }
    const rows = await db.all(`SELECT * FROM gvam_transactions WHERE ${w.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, [...p, limit + 1]);
    const items = rows.slice(0, limit).map(gvam.txShape);
    res.json({ items, next: rows.length > limit ? items[items.length - 1].at : null });
  }));
  r.get('/gvam/rate', ah(async (req, res) => res.json(await gvam.rateInfo(String(req.query.range || '24h')))));
  r.get('/gvam/quote', ah(async (req, res) => res.json(await gvam.quote(String(req.query.dir), Number(req.query.amount)))));
  r.get('/gvam/exchanges', ah(async (req, res) => res.json({ items: await gvam.exchangeHistory(req.user.id, 50) })));

  // ----- защита кошелька -----
  r.get('/wallet/security', ah(async (req, res) => res.json(await walletsec.status(req.user.id))));
  r.post('/wallet/pin', pinLim, ah(async (req, res) => res.json(await walletsec.setPin(req.user.id, req.body || {}))));
  r.post('/wallet/unlock', pinLim, ah(async (req, res) => { await walletsec.verifyPin(req.user.id, req.body?.pin); res.json({ ok: true }); }));
  r.post('/wallet/pin/reset', pinLim, ah(async (req, res) => res.json(await walletsec.resetPin(req.user.id, req.body?.password))));
  r.post('/wallet/freeze', pinLim, ah(async (req, res) => res.json(await walletsec.freeze(req.user.id, !!req.body?.on, { pin: req.body?.pin }))));
  r.put('/wallet/prefs', ah(async (req, res) => res.json(await walletsec.prefs(req.user.id, req.body || {}))));
  r.post('/wallet/confirm', money, ah(async (req, res) => res.status(201).json(await walletsec.prepare(req.user.id, req.sessionId, String(req.body?.op), req.body?.params || {}))));
  r.post('/wallet/confirm/:id/execute', pinLim, ah(async (req, res) => res.json(await walletsec.execute(req.user.id, req.sessionId, req.params.id, req.body?.pin))));
  r.post('/wallet/confirm/:id/cancel', ah(async (req, res) => { await walletsec.cancel(req.user.id, req.params.id); res.json({ ok: true }); }));
  r.get('/wallet/confirmations', ah(async (req, res) => res.json({ items: await walletsec.history(req.user.id) })));

  // ----- NFT и рынок -----
  r.get('/nft/collections', ah(async (req, res) => res.json({ items: await nft.listCollections() })));
  r.get('/nft/market', ah(async (req, res) => {
    const q = req.query;
    const num = (x) => (x === undefined || x === '' ? undefined : Number.isInteger(Number(x)) ? Number(x) : undefined);
    res.set('Cache-Control', 'private, max-age=5');
    res.json(await nft.browse({ collection: q.collection, rarity: q.rarity, min: num(q.min), max: num(q.max), q: q.q, sort: q.sort, limit: q.limit, offset: q.offset, seller: q.seller }));
  }));
  r.get('/nft/sales', ah(async (req, res) => res.json({ items: await nft.salesFeed(30) })));
  r.get('/nft/mine', ah(async (req, res) => res.json({ ...(await nft.ofUser(req.user.id, req.user.id)), listings: await nft.myListings(req.user.id) })));
  r.get('/nft/item/:id', ah(async (req, res) => res.json({ item: await nft.itemDetail(String(req.params.id).slice(0, 80), req.user.id) })));
  r.get('/users/:id/nft', ah(async (req, res) => res.json(await nft.ofUser(int(req.params.id, 'Пользователь'), req.user.id))));
  r.post('/nft/featured', ah(async (req, res) => { await nft.setFeatured(req.user.id, String(req.body?.itemId), !!req.body?.on); res.json({ ok: true }); }));
  r.post('/nft/cancel-listing', money, ah(async (req, res) => res.json(await nft.cancel(req.user.id, req.body?.listingId))));
  r.get('/nft/stats/:slug', ah(async (req, res) => { const c = await nft.getCollection(req.params.slug); res.json({ collection: c, stats: await nft.collectionStats(c.id) }); }));

  // ----- картинки студии -----
  async function saveImage(ownerId, buf, source, prompt = null) {
    const type = sniffImage(buf);
    if (!type) throw bad('Допустимы только PNG, JPEG и WebP.');
    if (buf.length > MAX_IMG) throw new HttpError(413, 'Картинка больше 600 КБ. Уменьшите её (редактор делает это автоматически).');
    const id = crypto.randomBytes(12).toString('hex');
    await db.run('INSERT INTO studio_images (id, owner_id, source, mime, data, size, prompt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [id, ownerId, source, type, buf, buf.length, prompt, nowIso()]);
    return id;
  }
  ctx.studioSaveImage = saveImage;
  r.get('/studio/images/:id', ah(async (req, res) => {
    const im = await db.get('SELECT * FROM studio_images WHERE id = ?', [String(req.params.id).slice(0, 40)]);
    if (!im) throw new HttpError(404, 'Изображение не найдено.');
    let ok = im.owner_id === req.user.id || (await rbac.can(req.user.role, 'nft.manage'));
    if (!ok) ok = !!(await db.get(`SELECT 1 AS x FROM nft_collections WHERE image_id = ? AND status != 'draft'`, [im.id]));
    if (!ok) throw new HttpError(404, 'Изображение не найдено.');
    res.set('Cache-Control', 'private, max-age=86400').type(im.mime).send(Buffer.from(im.data));
  }));
  r.post('/studio/images', need('nft.manage'), limiter({ windowMs: 60_000, limit: 20 }), imgBody, ah(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Файл не получен.');
    const id = await saveImage(req.user.id, req.body, String(req.query.source) === 'stylized' ? 'stylized' : 'upload');
    await ctx.audit({ actor: req.user.id, event: 'studio.image', target: id });
    res.status(201).json({ id, url: `/api/studio/images/${id}` });
  }));
  r.get('/studio/generator', need('nft.manage'), ah(async (req, res) => res.json(await imagegen.status(req.user.id))));
  r.post('/studio/generate', need('nft.manage'), limiter({ windowMs: 60_000, limit: 6 }, 'Слишком часто. Подождите минуту.'), ah(async (req, res) => {
    const ids = await imagegen.generate(req.user.id, req.body || {});
    res.status(201).json({ items: ids.map((id) => ({ id, url: `/api/studio/images/${id}` })) });
  }));
  r.get('/studio/my-images', need('nft.manage'), ah(async (req, res) => {
    const rows = await db.all('SELECT id, source, prompt, created_at FROM studio_images WHERE owner_id = ? ORDER BY created_at DESC LIMIT 60', [req.user.id]);
    res.json({ items: rows.map((x) => ({ id: x.id, url: `/api/studio/images/${x.id}`, source: x.source, prompt: x.prompt, at: x.created_at })) });
  }));
  // черновики — строго только свои
  r.get('/studio/drafts', need('nft.manage'), ah(async (req, res) => {
    const rows = await db.all('SELECT * FROM studio_drafts WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 100', [req.user.id]);
    res.json({ items: rows.map((x) => ({ id: x.id, kind: x.kind, title: x.title, payload: JSON.parse(x.payload), at: x.updated_at })) });
  }));
  r.put('/studio/drafts', need('nft.manage'), ah(async (req, res) => {
    const kind = v.oneOf(req.body?.kind, 'Тип', ['gift', 'collection'], { field: 'kind' });
    const payload = JSON.stringify(req.body?.payload ?? {});
    if (payload.length > 20_000) throw bad('Черновик слишком большой.');
    const title = String(req.body?.title ?? '').slice(0, 60);
    let id = req.body?.id ? String(req.body.id).slice(0, 40) : null;
    if (id) {
      const up = await db.run('UPDATE studio_drafts SET title = ?, payload = ?, updated_at = ? WHERE id = ? AND owner_id = ?', [title, payload, nowIso(), id, req.user.id]);
      if (!up.changes) throw new HttpError(404, 'Черновик не найден.');
    } else {
      id = crypto.randomUUID();
      await db.run('INSERT INTO studio_drafts (id, owner_id, kind, title, payload, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [id, req.user.id, kind, title, payload, nowIso()]);
    }
    res.json({ id });
  }));
  r.delete('/studio/drafts/:id', need('nft.manage'), ah(async (req, res) => {
    const d = await db.run('DELETE FROM studio_drafts WHERE id = ? AND owner_id = ?', [String(req.params.id), req.user.id]);
    if (!d.changes) throw new HttpError(404, 'Черновик не найден.');
    res.json({ ok: true });
  }));
  // применить картинку студии к обычному подарку (редактирование подарков — через /admin/gifts)
  r.post('/studio/gifts/:id/image', need('gifts.manage'), ah(async (req, res) => {
    const im = await db.get('SELECT * FROM studio_images WHERE id = ?', [String(req.body?.imageId)]);
    if (!im) throw new HttpError(404, 'Изображение не найдено.');
    if (im.size > 512 * 1024) throw bad('Для подарка картинка должна быть не больше 512 КБ.');
    const up = await db.run('UPDATE gifts_catalog SET image = ?, image_type = ?, image_id = ?, updated_at = ? WHERE id = ?', [im.data, im.mime, im.id, nowIso(), int(req.params.id)]);
    if (!up.changes) throw new HttpError(404, 'Подарок не найден.');
    await ctx.audit({ actor: req.user.id, event: 'studio.gift_image', target: req.params.id });
    res.json({ ok: true });
  }));
  return r;
}

/** Админская часть GVAM/NFT. Каждое действие — право на сервере + запись в журнал; корректировки балансов — отдельное право и причина. */
export function gvamAdminRoutes(ctx) {
  const { db, gvam, nft, walletsec, rbac, audit, hub } = ctx;
  const r = Router();
  r.use(requireAuth);
  const need = rbac.require;
  const reason = (b) => v.text(b?.reason ?? '', 'Причина', { min: 5, max: 300, field: 'reason' });

  r.get('/gvam/overview', need('gvam.view'), ah(async (req, res) => {
    const [settings, stats, rate] = await Promise.all([gvam.settings(), gvam.adminStats(), gvam.rateInfo('24h')]);
    res.json({ settings, stats, rate, canManage: await rbac.can(req.user.role, 'gvam.manage'), canAdjust: await rbac.can(req.user.role, 'gvam.adjust') });
  }));
  r.put('/gvam/settings', need('gvam.manage'), ah(async (req, res) => {
    const key = String(req.body?.key);
    res.json({ key, value: await gvam.setSetting(key, req.body?.value, req.user, reason(req.body)) });
  }));
  r.post('/gvam/rate', need('gvam.manage'), ah(async (req, res) => res.json({ rate: (await gvam.manualRate(req.user, Math.round(Number(req.body?.rate) * 1e4), req.body?.reason)) / 1e4 })));
  r.post('/gvam/adjust', need('gvam.adjust'), ah(async (req, res) => {
    const type = v.oneOf(req.body?.type, 'Тип', ['credit', 'debit'], { field: 'type' });
    const tx = await gvam.adminAdjust(req.user, int(req.body?.userId, 'Пользователь'), type, Number(req.body?.amount), reason(req.body));
    res.status(201).json({ tx: gvam.txShape(tx) });
  }));
  r.get('/gvam/transactions', need('gvam.view'), ah(async (req, res) => {
    const w = ['1=1'], p = [];
    if (req.query.userId) { w.push('t.user_id = ?'); p.push(int(req.query.userId)); }
    if (typeof req.query.kind === 'string' && /^[a-z_]{2,30}$/.test(req.query.kind)) { w.push('t.kind = ?'); p.push(req.query.kind); }
    const rows = await db.all(`SELECT t.*, u.username FROM gvam_transactions t LEFT JOIN users u ON u.id = t.user_id WHERE ${w.join(' AND ')} ORDER BY t.created_at DESC LIMIT 100`, p);
    res.json({ items: rows.map((x) => ({ ...gvam.txShape(x), userId: Number(x.user_id), username: x.username, actorId: x.actor_id })) });
  }));
  r.get('/gvam/exchanges', need('gvam.view'), ah(async (req, res) => {
    const rows = await db.all('SELECT e.*, u.username FROM gvam_exchanges e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.created_at DESC LIMIT 100');
    res.json({ items: rows.map((x) => ({ id: x.id, userId: Number(x.user_id), username: x.username, dir: x.direction, gvam: Number(x.gvam_amount), fee: Number(x.fee_gvc), total: Number(x.gvc_net), rate: Number(x.rate_e4) / 1e4, at: x.created_at })) });
  }));
  r.get('/gvam/suspicious', need('gvam.view'), ah(async (req, res) => {
    const since = new Date(Date.now() - 86400e3).toISOString();
    const big = await db.all(`SELECT t.*, u.username FROM gvam_transactions t JOIN users u ON u.id = t.user_id WHERE t.created_at >= ? AND t.amount >= 1000 ORDER BY t.amount DESC LIMIT 50`, [since]);
    const busy = await db.all(`SELECT user_id, COUNT(*) AS n FROM wallet_confirmations WHERE created_at >= ? GROUP BY user_id HAVING COUNT(*) >= 15 ORDER BY n DESC LIMIT 20`, [since]);
    const locked = await db.all(`SELECT w.user_id, w.failed_count, w.locked_until, u.username FROM wallet_security w JOIN users u ON u.id = w.user_id WHERE w.failed_count >= 3 ORDER BY w.failed_count DESC LIMIT 20`);
    res.json({ large: big.map((x) => ({ ...gvam.txShape(x), userId: Number(x.user_id), username: x.username })), busy: busy.map((x) => ({ userId: Number(x.user_id), ops: Number(x.n) })), pinFailures: locked.map((x) => ({ userId: Number(x.user_id), username: x.username, failed: Number(x.failed_count), lockedUntil: x.locked_until })) });
  }));
  r.post('/wallet/:id/freeze', need('gvam.manage'), ah(async (req, res) => {
    const uid = int(req.params.id, 'Пользователь'); const on = !!req.body?.on; const why = reason(req.body);
    await walletsec.freeze(uid, on, { byStaff: req.user.id });
    await audit({ actor: req.user.id, event: on ? 'admin.wallet.freeze' : 'admin.wallet.unfreeze', target: uid, reason: why });
    res.json({ ok: true });
  }));

  // ----- NFT-коллекции -----
  r.get('/nft/collections', need('nft.manage'), ah(async (req, res) => res.json({ items: await nft.listCollections({ publishedOnly: false }) })));
  r.post('/nft/collections', need('nft.manage'), ah(async (req, res) => res.status(201).json({ collection: await nft.createCollection(req.user, req.body || {}) })));
  r.put('/nft/collections/:id', need('nft.manage'), ah(async (req, res) => res.json({ collection: await nft.updateCollection(req.user, int(req.params.id), req.body || {}) })));
  r.post('/nft/collections/:id/preview', need('nft.manage'), ah(async (req, res) => {
    const col = await nft.getCollection(int(req.params.id));
    res.json(nft.preview({ seed: col.id * 97 + 13 + Number(req.body?.salt || 0), supply: col.supply, basePrice: col.basePrice, weights: col.config.weights, startNumber: col.config.startNumber }, 12));
  }));
  r.post('/nft/collections/:id/publish', need('nft.manage'), limiter({ windowMs: 60_000, limit: 3 }), ah(async (req, res) => res.json({ collection: await nft.publishCollection(req.user, int(req.params.id)) })));
  r.post('/nft/collections/:id/status', need('nft.manage'), ah(async (req, res) => { await nft.setCollectionStatus(req.user, int(req.params.id), String(req.body?.status)); res.json({ ok: true }); }));
  r.delete('/nft/collections/:id', need('nft.manage'), ah(async (req, res) => { await nft.deleteDraft(req.user, int(req.params.id)); res.json({ ok: true }); }));
  r.post('/nft/items/:id/return', need('gvam.adjust'), ah(async (req, res) => { await nft.adminReturnToTreasury(req.user, String(req.params.id), req.body?.reason); res.json({ ok: true }); }));
  r.get('/nft/listings', need('nft.manage'), ah(async (req, res) => res.json(await nft.browse({ limit: 60, sort: 'new' }))));
  r.post('/nft/listings/:id/cancel', need('nft.manage'), ah(async (req, res) => {
    const up = await db.run(`UPDATE nft_listings SET status = 'cancelled', closed_at = ? WHERE id = ? AND status = 'active'`, [nowIso(), String(req.params.id)]);
    if (!up.changes) throw new HttpError(404, 'Объявление не найдено.');
    await audit({ actor: req.user.id, event: 'nft.listing.admin_cancel', target: req.params.id, reason: reason(req.body) });
    res.json({ ok: true });
  }));
  return r;
}
