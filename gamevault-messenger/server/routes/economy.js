import express, { Router } from 'express';
import { HttpError, ah, bad, nowIso, uniqueSlug } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';
import { sniffImage } from './users.js';
import { assertCanMessage, isBlockedEither } from '../users.js';
import { RARITIES, GIFT_CATEGORIES, ANIMS, SETTING_DEFAULTS } from '../economy.js';

const MAX_GIFT_IMAGE = 512 * 1024;
const intParam = (x, label = 'Идентификатор') => {
  const n = Number(x);
  if (!Number.isInteger(n) || n <= 0) throw bad(`${label} указан неверно.`);
  return n;
};
const optDate = (x, label) => {
  if (x === undefined) return undefined;
  if (x === null || x === '') return null;
  const t = Date.parse(x);
  if (!Number.isFinite(t)) throw bad(`${label}: некорректная дата.`);
  return new Date(t).toISOString();
};

/** Пользовательская часть: кошелёк, каталог, коллекция, история звонков и подарков в чате. */
export function economyRoutes(ctx) {
  const { db, hub, economy } = ctx;
  const r = Router();
  r.use(requireAuth);
  const money = limiter({ windowMs: 60_000, limit: 40 }, 'Слишком много операций с GVC. Подождите минуту.');

  // ----- кошелёк -----
  r.get('/wallet', ah(async (req, res) => {
    await economy.ensureWelcome(req.user.id);
    const [bal, daily, s] = await Promise.all([economy.balanceOf(req.user.id), economy.dailyState(req.user.id), economy.settings()]);
    const unseen = await db.get('SELECT COUNT(*) AS n FROM user_gifts WHERE owner_id = ? AND seen = 0 AND revoked_at IS NULL', [req.user.id]);
    res.json({
      ...bal, daily, unseenGifts: Number(unseen.n), currency: 'GVC',
      enabled: !!s.enabled, transfers: { enabled: !!s.transfers_enabled, max: s.transfer_max, dailyMax: s.transfer_daily_max }, giftMessageMax: s.gift_message_max,
    });
  }));

  r.get('/wallet/transactions', ah(async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const before = parseInt(req.query.before, 10);
    const kind = String(req.query.kind || '');
    const rows = await db.all(
      `SELECT * FROM economy_transactions WHERE user_id = ? ${Number.isInteger(before) ? 'AND id < ?' : ''} ${kind ? 'AND kind = ?' : ''} ORDER BY id DESC LIMIT ?`,
      [req.user.id, ...(Number.isInteger(before) ? [before] : []), ...(kind ? [kind] : []), limit + 1]
    );
    const more = rows.length > limit;
    const items = rows.slice(0, limit).map((x) => ({ ...economy.txShape(x), cursor: x.id }));
    res.json({ items, next: more ? items[items.length - 1].cursor : null });
  }));

  r.post('/wallet/daily', money, ah(async (req, res) => {
    const tx = await economy.claimDaily(req.user.id);
    res.json({ tx: economy.txShape(tx), ...(await economy.balanceOf(req.user.id)) });
  }));

  r.post('/wallet/transfer', money, ah(async (req, res) => {
    const b = req.body || {};
    const to = intParam(b.toUserId, 'Получатель');
    const out = await economy.transfer(req.user.id, to, b.amount, { requestId: b.requestId, note: b.note ? v.line(b.note, 'Комментарий', { max: 100, required: false }) : null });
    res.json({ duplicate: out.duplicate, ...(await economy.balanceOf(req.user.id)) });
  }));

  // ----- каталог и отправка -----
  r.get('/gifts', ah(async (req, res) => {
    const items = await economy.catalog({ q: String(req.query.q || '').slice(0, 60), rarity: String(req.query.rarity || ''), category: String(req.query.category || ''), free: req.query.free === '1', sort: String(req.query.sort || '') });
    res.set('Cache-Control', 'private, max-age=15');
    res.json({ items, rarities: RARITIES });
  }));

  r.post('/gifts/send', money, ah(async (req, res) => {
    const b = req.body || {};
    const out = await economy.sendGift(req.user, { toUserId: b.toUserId, giftId: b.giftId, message: b.message, requestId: b.requestId, assertCanMessage });
    res.status(out.duplicate ? 200 : 201).json(out);
  }));

  r.get('/gifts/mine', ah(async (req, res) => {
    res.json({ items: await economy.collection(req.user.id, { q: String(req.query.q || ''), rarity: String(req.query.rarity || '') }) });
  }));

  r.post('/gifts/mine/seen', ah(async (req, res) => {
    await db.run('UPDATE user_gifts SET seen = 1 WHERE owner_id = ? AND seen = 0', [req.user.id]);
    res.json({ ok: true });
  }));

  r.patch('/gifts/mine/:id', ah(async (req, res) => {
    await economy.setHidden(req.user.id, intParam(req.params.id), !!req.body?.hidden);
    res.json({ ok: true });
  }));

  r.post('/gifts/mine/:id/transfer', money, ah(async (req, res) => {
    const out = await economy.transferGift(req.user, intParam(req.params.id), req.body?.toUserId, { message: req.body?.message, assertCanMessage });
    res.json(out);
  }));

  r.get('/gifts/history', ah(async (req, res) => {
    const dir = req.query.dir === 'sent' ? 'sent' : 'received';
    const before = parseInt(req.query.before, 10);
    const rows = await db.all(
      `SELECT gt.id, gt.kind, gt.from_id, gt.to_id, gt.message, gt.price, gt.created_at, g.id AS gid, g.name, g.art, g.rarity, g.image_type, g.updated_at AS g_updated,
              u.username AS other_username, u.display_name AS other_name
         FROM gift_transfers gt JOIN gifts_catalog g ON g.id = gt.gift_id
         LEFT JOIN users u ON u.id = ${dir === 'sent' ? 'gt.to_id' : 'gt.from_id'}
        WHERE ${dir === 'sent' ? 'gt.from_id' : 'gt.to_id'} = ? AND gt.kind IN ('send', 'transfer', 'admin') ${Number.isInteger(before) ? 'AND gt.id < ?' : ''}
        ORDER BY gt.id DESC LIMIT 51`,
      [req.user.id, ...(Number.isInteger(before) ? [before] : [])]
    );
    const items = rows.slice(0, 50).map((x) => ({
      id: x.id, kind: x.kind, giftId: x.gid, name: x.name, art: x.art, rarity: x.rarity, price: Number(x.price), message: x.message, createdAt: x.created_at,
      imageUrl: x.image_type ? `/api/gifts/${x.gid}/image?v=${encodeURIComponent(x.g_updated)}` : null,
      other: x.other_username ? { id: dir === 'sent' ? x.to_id : x.from_id, username: x.other_username, displayName: x.other_name } : null,
    }));
    res.json({ items, next: rows.length > 50 ? items[items.length - 1].id : null });
  }));

  r.get('/gifts/:id/image', ah(async (req, res) => {
    const g = await db.get('SELECT image, image_type FROM gifts_catalog WHERE id = ?', [intParam(req.params.id)]);
    if (!g?.image) throw new HttpError(404, 'Изображение не найдено.');
    res.set('Cache-Control', 'private, max-age=86400').type(g.image_type).send(Buffer.from(g.image));
  }));

  // ----- подарки в профиле другого человека -----
  r.get('/users/:id/gifts', ah(async (req, res) => {
    const id = intParam(req.params.id, 'Пользователь');
    const u = await db.get('SELECT id, status, privacy_profile FROM users WHERE id = ?', [id]);
    if (!u || u.status === 'deleted') throw new HttpError(404, 'Пользователь не найден.');
    if (id !== req.user.id) {
      if (await isBlockedEither(db, req.user.id, id)) return res.json({ items: [], hiddenByPrivacy: false });
      const pp = u.privacy_profile || 'everyone';
      const isContact = pp === 'contacts' ? !!(await db.get('SELECT 1 AS x FROM contacts WHERE owner_id = ? AND contact_id = ?', [id, req.user.id])) : false;
      if (pp === 'nobody' || (pp === 'contacts' && !isContact)) return res.json({ items: [], hiddenByPrivacy: true });
    }
    const items = await economy.collection(id, { visibleOnly: id !== req.user.id });
    res.json({ items: items.map(({ message, senderId, ...rest }) => ({ ...rest, ...(id === req.user.id ? { message, senderId } : {}) })).slice(0, 200), total: items.length });
  }));

  // ----- чат: звонки и подарки между двумя участниками -----
  r.get('/conversations/:id/timeline', ah(async (req, res) => {
    const convId = intParam(req.params.id);
    const m = await db.get('SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [convId, req.user.id]);
    if (!m) throw new HttpError(404, 'Чат не найден.');
    const conv = await db.get('SELECT kind FROM conversations WHERE id = ?', [convId]);
    if (conv?.kind !== 'dm') return res.json({ calls: [], gifts: [] });
    const calls = await db.all('SELECT * FROM call_history WHERE conversation_id = ? ORDER BY id DESC LIMIT 200', [convId]);
    const gifts = await db.all(
      `SELECT gt.id, gt.kind, gt.from_id, gt.to_id, gt.message, gt.created_at, g.id AS gid, g.name, g.art, g.rarity, g.anim, g.image_type
         FROM gift_transfers gt JOIN gifts_catalog g ON g.id = gt.gift_id
        WHERE gt.conversation_id = ? AND gt.kind IN ('send', 'transfer') ORDER BY gt.id DESC LIMIT 100`,
      [convId]
    );
    res.json({
      calls: calls.reverse().map(ctx.calls.entryShape),
      gifts: gifts.reverse().map((x) => ({ id: x.id, kind: x.kind, fromId: x.from_id, toId: x.to_id, message: x.message, createdAt: x.created_at, giftId: x.gid, name: x.name, art: x.art, rarity: x.rarity, anim: x.anim, imageUrl: x.image_type ? `/api/gifts/${x.gid}/image` : null })),
    });
  }));

  return r;
}

/** Админская часть. Права проверяются на сервере; любое действие пишется в журнал с причиной. */
export function economyAdminRoutes(ctx, { need }) {
  const { db, audit, economy } = ctx;
  const eco = Router();
  const gifts = Router();
  const reasonOf = (b) => v.text(b?.reason ?? '', 'Причина', { min: 3, max: 300, field: 'reason' });
  const paging = (q) => {
    const page = Math.max(parseInt(q.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(q.limit, 10) || 30, 1), 100);
    return { page, limit, offset: (page - 1) * limit };
  };

  // ===== экономика =====
  eco.get('/stats', need('economy.view'), ah(async (req, res) => {
    const day = new Date(Date.now() - 24 * 3600_000).toISOString();
    const n = (row) => Number(row?.n ?? 0);
    const [wallets, supply, earned, spent, tx24, giftsAll, gifts24, giftSpend, top, byRarity] = await Promise.all([
      db.get('SELECT COUNT(*) AS n FROM user_wallets'),
      db.get('SELECT COALESCE(SUM(balance), 0) AS n FROM user_wallets'),
      db.get('SELECT COALESCE(SUM(total_earned), 0) AS n FROM user_wallets'),
      db.get('SELECT COALESCE(SUM(total_spent), 0) AS n FROM user_wallets'),
      db.get('SELECT COUNT(*) AS n FROM economy_transactions WHERE created_at >= ?', [day]),
      db.get(`SELECT COUNT(*) AS n FROM gift_transfers WHERE kind = 'send'`),
      db.get(`SELECT COUNT(*) AS n FROM gift_transfers WHERE kind = 'send' AND created_at >= ?`, [day]),
      db.get(`SELECT COALESCE(SUM(amount), 0) AS n FROM economy_transactions WHERE kind = 'purchase'`),
      db.all(`SELECT id, name, art, sold_count FROM gifts_catalog WHERE sold_count > 0 ORDER BY sold_count DESC, id LIMIT 5`),
      db.all(`SELECT g.rarity, COUNT(*) AS n FROM user_gifts ug JOIN gifts_catalog g ON g.id = ug.gift_id WHERE ug.revoked_at IS NULL GROUP BY g.rarity`),
    ]);
    res.json({
      wallets: n(wallets), supply: n(supply), earned: n(earned), spent: n(spent), tx24h: n(tx24), giftsSent: n(giftsAll), giftsSent24h: n(gifts24), giftSpend: n(giftSpend),
      topGifts: top.map((g) => ({ id: g.id, name: g.name, art: g.art, sold: Number(g.sold_count) })),
      byRarity: Object.fromEntries(byRarity.map((x) => [x.rarity, Number(x.n)])),
    });
  }));

  eco.get('/transactions', need('economy.view'), ah(async (req, res) => {
    const { page, limit, offset } = paging(req.query);
    const where = []; const args = [];
    if (req.query.userId) { where.push('t.user_id = ?'); args.push(intParam(req.query.userId)); }
    if (req.query.kind) { where.push('t.kind = ?'); args.push(String(req.query.kind).slice(0, 30)); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await db.get(`SELECT COUNT(*) AS n FROM economy_transactions t ${w}`, args);
    const rows = await db.all(
      `SELECT t.*, u.username FROM economy_transactions t JOIN users u ON u.id = t.user_id ${w} ORDER BY t.id DESC LIMIT ? OFFSET ?`, [...args, limit, offset]
    );
    res.json({ items: rows.map((x) => ({ ...economy.txShape(x), username: x.username })), total: Number(total.n), page, limit });
  }));

  eco.get('/suspicious', need('economy.view'), ah(async (req, res) => {
    const s = await economy.settings();
    const hour = new Date(Date.now() - 3600_000).toISOString();
    const day = new Date(Date.now() - 24 * 3600_000).toISOString();
    const [big, burst, loops] = await Promise.all([
      db.all(
        `SELECT t.*, u.username FROM economy_transactions t JOIN users u ON u.id = t.user_id
          WHERE t.amount >= ? AND t.kind IN ('admin_credit', 'admin_debit', 'transfer_out', 'purchase') ORDER BY t.id DESC LIMIT 30`, [s.suspicious_amount]
      ),
      db.all(
        `SELECT t.user_id, u.username, COUNT(*) AS n FROM economy_transactions t JOIN users u ON u.id = t.user_id
          WHERE t.created_at >= ? AND t.kind NOT IN ('bonus') GROUP BY t.user_id, u.username HAVING COUNT(*) >= ? ORDER BY COUNT(*) DESC LIMIT 20`, [hour, s.suspicious_burst]
      ),
      db.all(
        `SELECT a.user_id AS a_id, b.user_id AS b_id, COUNT(*) AS n FROM economy_transactions a
           JOIN economy_transactions b ON a.kind = 'transfer_out' AND b.kind = 'transfer_out' AND a.ref_id = CAST(b.user_id AS TEXT) AND b.ref_id = CAST(a.user_id AS TEXT)
          WHERE a.created_at >= ? AND a.user_id < b.user_id GROUP BY a.user_id, b.user_id ORDER BY COUNT(*) DESC LIMIT 20`, [day]
      ),
    ]);
    res.json({
      large: big.map((x) => ({ ...economy.txShape(x), username: x.username })),
      burst: burst.map((x) => ({ userId: x.user_id, username: x.username, count: Number(x.n) })),
      loops: loops.map((x) => ({ a: x.a_id, b: x.b_id, count: Number(x.n) })),
      thresholds: { amount: s.suspicious_amount, burst: s.suspicious_burst },
    });
  }));

  eco.get('/wallet/:userId', need('economy.view'), ah(async (req, res) => {
    const id = intParam(req.params.userId);
    const u = await db.get('SELECT id, username, display_name FROM users WHERE id = ?', [id]);
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    const rows = await db.all('SELECT * FROM economy_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 20', [id]);
    res.json({ user: { id: u.id, username: u.username, displayName: u.display_name }, ...(await economy.balanceOf(id)), recent: rows.map(economy.txShape) });
  }));

  eco.post('/adjust', need('economy.adjust'), ah(async (req, res) => {
    const b = req.body || {};
    const userId = intParam(b.userId, 'Пользователь');
    const type = v.oneOf(b.type, 'Тип операции', ['credit', 'debit'], { field: 'type' });
    const reason = reasonOf(b);
    // разделение обязанностей: свой собственный баланс может менять только владелец
    if (userId === req.user.id && req.user.role !== 'owner') throw new HttpError(403, 'Нельзя менять собственный баланс.');
    const tx = await economy.adminAdjust({ actor: req.user, userId, amount: b.amount, direction: type === 'debit' ? -1 : 1, reason, ip: req.ip });
    res.json({ tx: economy.txShape(tx) });
  }));

  eco.post('/refund', need('economy.adjust'), ah(async (req, res) => {
    const tx = await economy.adminRefund({ actor: req.user, txUid: String(req.body?.txId || ''), reason: reasonOf(req.body), ip: req.ip });
    res.json({ tx: economy.txShape(tx) });
  }));

  eco.get('/settings', need('economy.view'), ah(async (req, res) => {
    res.json({ settings: await economy.settings(), defaults: Object.fromEntries(Object.entries(SETTING_DEFAULTS).map(([k, x]) => [k, Number(x)])) });
  }));

  eco.put('/settings', need('economy.settings'), ah(async (req, res) => {
    const reason = reasonOf(req.body);
    const before = await economy.settings();
    const input = req.body?.settings || {};
    const old = {}; const next = {};
    for (const [k, val] of Object.entries(input)) {
      const n = await economy.setSetting(k, val);
      if (before[k] !== n) { old[k] = before[k]; next[k] = n; }
    }
    await audit({ actor: req.user.id, event: 'economy_settings', ip: req.ip, old, next, reason });
    res.json({ settings: await economy.settings() });
  }));

  // ===== подарки =====
  const COLS = economy.GIFT_COLS;
  const imageBody = express.raw({ type: () => true, limit: MAX_GIFT_IMAGE + 1024 });
  const loadGift = async (id) => {
    const g = await db.get(`SELECT ${COLS} FROM gifts_catalog WHERE id = ?`, [intParam(id)]);
    if (!g) throw new HttpError(404, 'Подарок не найден.');
    return g;
  };

  function readGift(b, { partial = false } = {}) {
    const out = {};
    const has = (k) => b[k] !== undefined;
    if (!partial || has('name')) out.name = v.line(b.name, 'Название', { min: 2, max: 60, field: 'name' });
    if (!partial || has('description')) out.description = v.text(b.description ?? '', 'Описание', { max: 300, required: false, field: 'description' });
    if (!partial || has('rarity')) out.rarity = v.oneOf(b.rarity ?? 'common', 'Редкость', RARITIES, { field: 'rarity' });
    if (!partial || has('category')) out.category = v.oneOf(b.category ?? 'regular', 'Категория', GIFT_CATEGORIES, { field: 'category' });
    if (!partial || has('price')) {
      const p = Number(b.price ?? 0);
      if (!Number.isInteger(p) || p < 0 || p > 1_000_000) throw bad('Цена — целое число от 0 до 1 000 000 GVC.', 'price');
      out.price = p;
    }
    if (!partial || has('art')) out.art = v.line(b.art ?? '🎁', 'Символ', { min: 1, max: 16, field: 'art' });
    if (!partial || has('anim')) out.anim = v.oneOf(b.anim ?? 'pop', 'Анимация', ANIMS, { field: 'anim' });
    if (has('enabled')) out.enabled = b.enabled ? 1 : 0;
    if (has('adminOnly')) out.admin_only = b.adminOnly ? 1 : 0;
    if (has('transferable')) out.transferable = b.transferable ? 1 : 0;
    if (has('sort')) out.sort = Math.max(-9999, Math.min(9999, parseInt(b.sort, 10) || 0));
    if (has('stockLimit')) {
      if (b.stockLimit === null || b.stockLimit === '') out.stock_limit = null;
      else { const n = Number(b.stockLimit); if (!Number.isInteger(n) || n < 1 || n > 10_000_000) throw bad('Тираж — целое число от 1.', 'stockLimit'); out.stock_limit = n; }
    }
    const from = optDate(b.availableFrom, 'Начало продаж'); if (from !== undefined) out.available_from = from;
    const until = optDate(b.availableUntil, 'Конец продаж'); if (until !== undefined) out.available_until = until;
    if (out.available_from && out.available_until && out.available_from > out.available_until) throw bad('Дата окончания раньше даты начала.', 'availableUntil');
    return out;
  }

  gifts.get('/', need('gifts.manage'), ah(async (req, res) => {
    const rows = await db.all(`SELECT ${COLS} FROM gifts_catalog ORDER BY sort, id`);
    res.json({ items: rows.map((g) => economy.giftShape(g, { admin: true })), rarities: RARITIES, categories: GIFT_CATEGORIES, anims: ANIMS });
  }));

  gifts.post('/', need('gifts.manage'), ah(async (req, res) => {
    const f = readGift(req.body || {});
    const now = nowIso();
    const slug = await uniqueSlug(db, 'gifts_catalog', f.name);
    const row = await db.get(
      `INSERT INTO gifts_catalog (slug, name, description, rarity, category, price, art, anim, enabled, admin_only, transferable, stock_limit, available_from, available_until, sort, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [slug, f.name, f.description || '', f.rarity, f.category, f.price, f.art, f.anim, f.enabled ?? 1, f.admin_only ?? 0, f.transferable ?? 1, f.stock_limit ?? null,
        f.available_from ?? null, f.available_until ?? null, f.sort ?? 0, req.user.id, now, now]
    );
    await audit({ actor: req.user.id, event: 'gift_create', target: row.id, ip: req.ip, next: { name: f.name, rarity: f.rarity, price: f.price }, reason: req.body?.reason || null });
    res.status(201).json({ gift: economy.giftShape(await loadGift(row.id), { admin: true }) });
  }));

  gifts.put('/:id', need('gifts.manage'), ah(async (req, res) => {
    const g = await loadGift(req.params.id);
    const f = readGift(req.body || {}, { partial: true });
    const keys = Object.keys(f);
    if (keys.length) await db.run(`UPDATE gifts_catalog SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => f[k]), nowIso(), g.id]);
    const old = {}; const next = {};
    for (const k of keys) if (String(g[k]) !== String(f[k])) { old[k] = g[k]; next[k] = f[k]; }
    await audit({ actor: req.user.id, event: 'gift_update', target: g.id, ip: req.ip, old, next, reason: req.body?.reason || null });
    res.json({ gift: economy.giftShape(await loadGift(g.id), { admin: true }) });
  }));

  gifts.put('/:id/image', need('gifts.manage'), imageBody, ah(async (req, res) => {
    const g = await loadGift(req.params.id);
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Файл не получен.');
    if (buf.length > MAX_GIFT_IMAGE) throw bad('Изображение слишком большое (максимум 512 КБ).');
    const type = sniffImage(buf);
    if (!type) throw bad('Допустимы только изображения JPEG, PNG и WebP.');
    await db.run('UPDATE gifts_catalog SET image = ?, image_type = ?, updated_at = ? WHERE id = ?', [buf, type, nowIso(), g.id]);
    await audit({ actor: req.user.id, event: 'gift_image', target: g.id, ip: req.ip });
    res.json({ gift: economy.giftShape(await loadGift(g.id), { admin: true }) });
  }));

  gifts.delete('/:id/image', need('gifts.manage'), ah(async (req, res) => {
    const g = await loadGift(req.params.id);
    await db.run('UPDATE gifts_catalog SET image = NULL, image_type = NULL, updated_at = ? WHERE id = ?', [nowIso(), g.id]);
    await audit({ actor: req.user.id, event: 'gift_image_remove', target: g.id, ip: req.ip });
    res.json({ gift: economy.giftShape(await loadGift(g.id), { admin: true }) });
  }));

  gifts.delete('/:id', need('gifts.manage'), ah(async (req, res) => {
    const g = await loadGift(req.params.id);
    const used = await db.get('SELECT COUNT(*) AS n FROM user_gifts WHERE gift_id = ?', [g.id]);
    if (Number(used.n) > 0) throw new HttpError(409, 'Подарок уже есть у пользователей — его можно только отключить.');
    await db.run('DELETE FROM gifts_catalog WHERE id = ?', [g.id]);
    await audit({ actor: req.user.id, event: 'gift_delete', target: g.id, ip: req.ip, old: { name: g.name }, reason: req.body?.reason || null });
    res.json({ ok: true });
  }));

  gifts.post('/grant', need('gifts.manage'), ah(async (req, res) => {
    const b = req.body || {};
    const ug = await economy.adminGrant({ actor: req.user, toUserId: intParam(b.userId, 'Пользователь'), giftId: intParam(b.giftId, 'Подарок'), message: b.message, reason: reasonOf(b), ip: req.ip });
    res.status(201).json({ id: ug.id });
  }));

  gifts.post('/revoke', need('gifts.manage'), ah(async (req, res) => {
    await economy.adminRevoke({ actor: req.user, userGiftId: intParam(req.body?.userGiftId), reason: reasonOf(req.body), ip: req.ip });
    res.json({ ok: true });
  }));

  gifts.get('/history', need('gifts.manage'), ah(async (req, res) => {
    const { page, limit, offset } = paging(req.query);
    const where = []; const args = [];
    if (req.query.userId) { const id = intParam(req.query.userId); where.push('(gt.from_id = ? OR gt.to_id = ?)'); args.push(id, id); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await db.get(`SELECT COUNT(*) AS n FROM gift_transfers gt ${w}`, args);
    const rows = await db.all(
      `SELECT gt.id, gt.user_gift_id, gt.kind, gt.from_id, gt.to_id, gt.price, gt.created_at, g.name, g.art, g.rarity, fu.username AS from_name, tu.username AS to_name
         FROM gift_transfers gt JOIN gifts_catalog g ON g.id = gt.gift_id LEFT JOIN users fu ON fu.id = gt.from_id LEFT JOIN users tu ON tu.id = gt.to_id
         ${w} ORDER BY gt.id DESC LIMIT ? OFFSET ?`, [...args, limit, offset]
    );
    res.json({
      items: rows.map((x) => ({ id: x.id, userGiftId: x.user_gift_id, kind: x.kind, fromId: x.from_id, toId: x.to_id, from: x.from_name, to: x.to_name, price: Number(x.price), createdAt: x.created_at, name: x.name, art: x.art, rarity: x.rarity })),
      total: Number(total.n), page, limit,
    });
  }));

  gifts.get('/user/:userId', need('gifts.manage'), ah(async (req, res) => {
    res.json({ items: await economy.collection(intParam(req.params.userId)) });
  }));

  return { eco, gifts };
}
