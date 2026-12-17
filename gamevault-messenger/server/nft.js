import crypto from 'node:crypto';
import { HttpError, bad, nowIso, uniqueSlug } from './util.js';

/**
 * NFT GameVault — внутренние коллекционные предметы приложения (НЕ блокчейн-токены и не криптоактивы).
 * Владелец и история хранятся в БД; право собственности меняется только в транзакции на сервере.
 * Ценность не гарантируется: цена на рынке задаётся людьми.
 */
export const NFT_RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'];
export const RARITY_WEIGHTS = { common: 52, uncommon: 24, rare: 13, epic: 7, legendary: 3, mythic: 1 };
export const RARITY_MULT = { common: 1, uncommon: 1.5, rare: 2.5, epic: 5, legendary: 10, mythic: 25 };
export const MAX_SUPPLY = 500;
export const MODELS = ['Orb', 'Crystal', 'Star', 'Hex', 'Ring', 'Wave', 'Leaf', 'Bolt', 'Crown', 'Shield'];
export const SYMBOLS = ['★', '◆', '✦', '☾', '❖', '♞', '⚡', '✿', '☀', '⌘', '♛', '☗'];
export const BACKGROUNDS = [
  ['#1b2a49', '#3b5bdb'], ['#2b1b49', '#9c36b5'], ['#0b3d3a', '#12b886'], ['#4a1d1d', '#f03e3e'], ['#3d2f0b', '#fab005'],
  ['#0b2f45', '#15aabf'], ['#2d1b3d', '#e64980'], ['#1a1a2e', '#7048e8'], ['#1d3b1d', '#82c91e'], ['#40240f', '#fd7e14'],
];
export const PATTERNS = 12;

// детерминированный ГПСЧ: один и тот же сид даёт те же атрибуты (воспроизводимо и проверяемо)
function prng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];
function pickRarity(rnd, weights) {
  const tot = NFT_RARITIES.reduce((a, r) => a + (weights[r] ?? 0), 0);
  let x = rnd() * tot;
  for (const r of NFT_RARITIES) { x -= weights[r] ?? 0; if (x < 0) return r; }
  return 'common';
}
/** Атрибуты экземпляра по сиду коллекции и номеру. Чем реже редкость — тем больше «украшений» и сильнее эффекты. */
export function genAttrs(seed, number, rarity, weights = RARITY_WEIGHTS) {
  const rnd = prng((seed * 7919 + number * 104729) >>> 0);
  const rk = NFT_RARITIES.indexOf(rarity);
  const model = pick(rnd, MODELS), symbol = pick(rnd, SYMBOLS), bgIdx = Math.floor(rnd() * BACKGROUNDS.length);
  const tot = NFT_RARITIES.reduce((a, r) => a + (weights[r] ?? 0), 0);
  return {
    model, symbol, bg: BACKGROUNDS[bgIdx], bgIdx, pattern: 1 + Math.floor(rnd() * PATTERNS), hue: Math.floor(rnd() * 360),
    decor: Math.min(5, rk), glow: rk >= 3, shimmer: rk >= 4, aura: rk >= 5, rarityPct: Math.round(((weights[rarity] ?? 0) / tot) * 1000) / 10,
  };
}

const parse = (s, d = {}) => { try { return JSON.parse(s); } catch { return d; } };

export function createNft({ db, hub, audit, gvam }) {
  const itemShape = (r, extra = {}) => ({
    id: r.id, collectionId: Number(r.collection_id), collection: r.coll_name || undefined, collectionSlug: r.coll_slug || undefined, number: Number(r.number),
    supply: r.coll_supply != null ? Number(r.coll_supply) : undefined, rarity: r.rarity, attrs: parse(r.attrs), ownerId: r.owner_id == null ? null : Number(r.owner_id),
    imageId: r.coll_image || null, artKind: r.coll_art_kind || 'glyph', featured: !!Number(r.featured || 0), mintedAt: r.minted_at, ...extra,
  });
  const ITEM_SQL = `SELECT i.*, c.name AS coll_name, c.slug AS coll_slug, c.supply AS coll_supply, c.image_id AS coll_image, c.art_kind AS coll_art_kind FROM nft_items i JOIN nft_collections c ON c.id = i.collection_id`;
  const money = (n) => { n = Number(n); if (!Number.isInteger(n) || n < 1 || n > 10_000_000) throw bad('Цена: целое число GVAM от 1 до 10 000 000.'); return n; };

  // ---------- коллекции (админ / Gift Studio) ----------
  function cleanCollection(b, partial = false) {
    const out = {};
    if (!partial || b.name !== undefined) { const n = String(b.name || '').trim(); if (n.length < 2 || n.length > 40) throw bad('Название коллекции: от 2 до 40 символов.'); out.name = n; }
    if (!partial || b.description !== undefined) { const d = String(b.description || '').trim(); if (d.length > 300) throw bad('Описание: до 300 символов.'); out.description = d; }
    if (!partial || b.supply !== undefined) { const s = Number(b.supply); if (!Number.isInteger(s) || s < 1 || s > MAX_SUPPLY) throw bad(`Тираж: от 1 до ${MAX_SUPPLY}.`); out.supply = s; }
    if (!partial || b.basePrice !== undefined) out.base_price = money(b.basePrice ?? 10);
    if (b.artKind !== undefined) { if (!['glyph', 'image'].includes(b.artKind)) throw bad('Тип оформления указан неверно.'); out.art_kind = b.artKind; }
    if (b.artGlyph !== undefined) out.art_glyph = String(b.artGlyph || '').slice(0, 4) || null;
    if (b.imageId !== undefined) out.image_id = b.imageId ? String(b.imageId).slice(0, 64) : null;
    if (b.rarityWeights !== undefined) {
      const w = {};
      for (const r of NFT_RARITIES) { const x = Number(b.rarityWeights?.[r] ?? RARITY_WEIGHTS[r]); if (!Number.isFinite(x) || x < 0 || x > 100) throw bad('Вес редкости: от 0 до 100.'); w[r] = x; }
      if (!Object.values(w).some((x) => x > 0)) throw bad('Хотя бы одна редкость должна иметь вес больше нуля.');
      out.weights = w;
    }
    if (b.startNumber !== undefined) { const n = Number(b.startNumber); if (!Number.isInteger(n) || n < 1 || n > 100000) throw bad('Начальный номер: от 1 до 100000.'); out.startNumber = n; }
    return out;
  }
  async function imageOk(id) {
    if (!id) return;
    const r = await db.get('SELECT id FROM studio_images WHERE id = ?', [id]);
    if (!r) throw bad('Изображение не найдено.');
  }
  async function createCollection(actor, b) {
    const c = cleanCollection(b);
    await imageOk(c.image_id);
    const now = nowIso();
    const slug = await uniqueSlug(db, 'nft_collections', c.name);
    const cfg = JSON.stringify({ weights: c.weights || RARITY_WEIGHTS, startNumber: c.startNumber || 1 });
    const seed = crypto.randomInt(1, 2_000_000_000);
    const ins = await db.run(
      `INSERT INTO nft_collections (slug, name, description, status, supply, base_price, art_kind, art_glyph, image_id, config, seed, creator_id, created_at, updated_at) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [slug, c.name, c.description || '', c.supply, c.base_price, c.art_kind || 'glyph', c.art_glyph ?? null, c.image_id ?? null, cfg, seed, actor.id, now, now]);
    await audit({ actor: actor.id, event: 'nft.collection.create', target: slug, meta: { supply: c.supply } });
    return getCollection(slug);
  }
  async function updateCollection(actor, id, b) {
    const col = await db.get('SELECT * FROM nft_collections WHERE id = ?', [id]);
    if (!col) throw new HttpError(404, 'Коллекция не найдена.');
    const c = cleanCollection(b, true);
    await imageOk(c.image_id);
    const published = col.status !== 'draft';
    if (published && (c.supply !== undefined || c.weights || c.startNumber !== undefined)) throw new HttpError(409, 'У опубликованной коллекции нельзя менять тираж и редкости.');
    const sets = [], vals = [];
    for (const k of ['name', 'description', 'supply', 'base_price', 'art_kind', 'art_glyph', 'image_id']) if (c[k] !== undefined) { sets.push(`${k} = ?`); vals.push(c[k]); }
    if (c.weights || c.startNumber !== undefined) { const cf = parse(col.config); sets.push('config = ?'); vals.push(JSON.stringify({ weights: c.weights || cf.weights || RARITY_WEIGHTS, startNumber: c.startNumber || cf.startNumber || 1 })); }
    if (!sets.length) return getCollection(col.slug);
    sets.push('updated_at = ?'); vals.push(nowIso(), id);
    await db.run(`UPDATE nft_collections SET ${sets.join(', ')} WHERE id = ?`, vals);
    await audit({ actor: actor.id, event: 'nft.collection.update', target: col.slug });
    return getCollection(col.slug);
  }
  const collShape = (c, extra = {}) => ({ id: Number(c.id), slug: c.slug, name: c.name, description: c.description, status: c.status, supply: Number(c.supply), minted: Number(c.minted), basePrice: Number(c.base_price), artKind: c.art_kind, artGlyph: c.art_glyph, imageId: c.image_id, config: parse(c.config), createdAt: c.created_at, publishedAt: c.published_at, ...extra });
  async function getCollection(slugOrId) {
    const c = await db.get(`SELECT * FROM nft_collections WHERE ${/^\d+$/.test(String(slugOrId)) ? 'id' : 'slug'} = ?`, [slugOrId]);
    if (!c) throw new HttpError(404, 'Коллекция не найдена.');
    return collShape(c);
  }
  async function listCollections({ publishedOnly = true } = {}) {
    const rows = await db.all(`SELECT * FROM nft_collections ${publishedOnly ? `WHERE status = 'published'` : ''} ORDER BY id DESC LIMIT 200`);
    const out = [];
    for (const c of rows) {
      const st = await db.get(`SELECT MIN(price) AS floor, COUNT(*) AS n FROM nft_listings l JOIN nft_items i ON i.id = l.item_id WHERE i.collection_id = ? AND l.status = 'active'`, [c.id]);
      out.push(collShape(c, { floor: st.floor == null ? null : Number(st.floor), listed: Number(st.n) }));
    }
    return out;
  }
  /** Публикация: выпускаем ВСЕ экземпляры сразу (уникальные номера 1..N) и ставим их на первичную продажу. Дублей ID быть не может (PRIMARY KEY + UNIQUE(collection, number)). */
  async function publishCollection(actor, id) {
    const col = await db.get('SELECT * FROM nft_collections WHERE id = ?', [id]);
    if (!col) throw new HttpError(404, 'Коллекция не найдена.');
    if (col.status !== 'draft') throw new HttpError(409, 'Коллекция уже опубликована.');
    const cfg = parse(col.config);
    const weights = cfg.weights || RARITY_WEIGHTS, start = cfg.startNumber || 1;
    const rnd = prng(Number(col.seed) ^ 0x9e3779b9);
    await db.tx(async (t) => {
      const claim = await t.run(`UPDATE nft_collections SET status = 'published', minted = ?, published_at = ?, updated_at = ? WHERE id = ? AND status = 'draft'`, [col.supply, nowIso(), nowIso(), id]);
      if (!claim.changes) throw new HttpError(409, 'Коллекция уже опубликована.');
      for (let i = 0; i < col.supply; i++) {
        const number = start + i, rarity = pickRarity(rnd, weights);
        const attrs = genAttrs(Number(col.seed), number, rarity, weights);
        const itemId = `${col.slug}-${number}`;
        await t.run('INSERT INTO nft_items (id, collection_id, number, pattern_no, rarity, attrs, owner_id, featured, minted_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)', [itemId, id, number, attrs.pattern, rarity, JSON.stringify(attrs), nowIso(), nowIso()]);
        await t.run('INSERT INTO nft_listings (id, item_id, seller_id, price, status, fee, created_at) VALUES (?, ?, NULL, ?, ?, 0, ?)', [crypto.randomUUID(), itemId, Math.max(1, Math.round(col.base_price * RARITY_MULT[rarity])), 'active', nowIso()]);
        await t.run(`INSERT INTO nft_owner_history (item_id, from_user, to_user, kind, price, created_at) VALUES (?, NULL, NULL, 'mint', NULL, ?)`, [itemId, nowIso()]);
      }
    });
    await audit({ actor: actor.id, event: 'nft.collection.publish', target: col.slug, meta: { supply: Number(col.supply) } });
    return getCollection(col.slug);
  }
  async function setCollectionStatus(actor, id, status) {
    if (!['published', 'hidden'].includes(status)) throw bad('Статус указан неверно.');
    const col = await db.get('SELECT * FROM nft_collections WHERE id = ?', [id]);
    if (!col || col.status === 'draft') throw new HttpError(409, 'Сначала опубликуйте коллекцию.');
    await db.run('UPDATE nft_collections SET status = ?, updated_at = ? WHERE id = ?', [status, nowIso(), id]);
    await audit({ actor: actor.id, event: 'nft.collection.' + status, target: col.slug });
  }
  async function deleteDraft(actor, id) {
    const col = await db.get('SELECT * FROM nft_collections WHERE id = ?', [id]);
    if (!col) throw new HttpError(404, 'Коллекция не найдена.');
    if (col.status !== 'draft') throw new HttpError(409, 'Опубликованную коллекцию удалить нельзя — её можно скрыть.');
    await db.run(`DELETE FROM nft_collections WHERE id = ? AND status = 'draft'`, [id]);
    await audit({ actor: actor.id, event: 'nft.collection.delete_draft', target: col.slug });
  }

  // ---------- рынок ----------
  const SORTS = {
    price_asc: 'l.price ASC, l.created_at ASC', price_desc: 'l.price DESC, l.created_at ASC', new: 'l.created_at DESC',
    rarity: `CASE i.rarity WHEN 'mythic' THEN 0 WHEN 'legendary' THEN 1 WHEN 'epic' THEN 2 WHEN 'rare' THEN 3 WHEN 'uncommon' THEN 4 ELSE 5 END ASC, l.price ASC`,
    number: 'i.number ASC',
  };
  async function browse({ collection, rarity, min, max, q, sort = 'price_asc', limit = 30, offset = 0, seller } = {}) {
    const w = [`l.status = 'active'`, `c.status = 'published'`], p = [];
    if (collection) { w.push('c.slug = ?'); p.push(String(collection)); }
    if (rarity && NFT_RARITIES.includes(rarity)) { w.push('i.rarity = ?'); p.push(rarity); }
    if (Number.isInteger(min)) { w.push('l.price >= ?'); p.push(min); }
    if (Number.isInteger(max)) { w.push('l.price <= ?'); p.push(max); }
    if (seller === 'primary') w.push('l.seller_id IS NULL'); else if (seller === 'users') w.push('l.seller_id IS NOT NULL');
    if (q) { const n = String(q).trim().replace(/^#/, ''); if (/^\d+$/.test(n)) { w.push('i.number = ?'); p.push(Number(n)); } else { w.push(`(c.name LIKE ? ESCAPE '\\' OR i.id LIKE ? ESCAPE '\\')`); const like = '%' + n.slice(0, 40).replace(/[\\%_]/g, (m) => '\\' + m) + '%'; p.push(like, like); } }
    limit = Math.min(Math.max(Number(limit) || 30, 1), 60); offset = Math.max(Number(offset) || 0, 0);
    const where = w.join(' AND ');
    const rows = await db.all(`SELECT l.id AS listing_id, l.price, l.seller_id, l.created_at AS listed_at, i.*, c.name AS coll_name, c.slug AS coll_slug, c.supply AS coll_supply, c.image_id AS coll_image, c.art_kind AS coll_art_kind FROM nft_listings l JOIN nft_items i ON i.id = l.item_id JOIN nft_collections c ON c.id = i.collection_id WHERE ${where} ORDER BY ${SORTS[sort] || SORTS.price_asc} LIMIT ? OFFSET ?`, [...p, limit, offset]);
    const tot = await db.get(`SELECT COUNT(*) AS n FROM nft_listings l JOIN nft_items i ON i.id = l.item_id JOIN nft_collections c ON c.id = i.collection_id WHERE ${where}`, p);
    return { total: Number(tot.n), items: rows.map((r) => itemShape(r, { listing: { id: r.listing_id, price: Number(r.price), sellerId: r.seller_id == null ? null : Number(r.seller_id), primary: r.seller_id == null, at: r.listed_at } })) };
  }
  async function itemDetail(id, viewerId) {
    const r = await db.get(`${ITEM_SQL} WHERE i.id = ?`, [id]);
    if (!r) throw new HttpError(404, 'NFT не найден.');
    const owner = r.owner_id ? await db.get('SELECT id, username, display_name FROM users WHERE id = ?', [r.owner_id]) : null;
    const listing = await db.get(`SELECT id, price, seller_id, created_at FROM nft_listings WHERE item_id = ? AND status = 'active'`, [id]);
    const hist = await db.all(`SELECT h.*, f.username AS from_name, t.username AS to_name FROM nft_owner_history h LEFT JOIN users f ON f.id = h.from_user LEFT JOIN users t ON t.id = h.to_user WHERE h.item_id = ? ORDER BY h.id DESC LIMIT 50`, [id]);
    const sales = await db.all(`SELECT price, closed_at FROM nft_listings WHERE item_id = ? AND status = 'sold' ORDER BY closed_at ASC LIMIT 100`, [id]);
    const st = await collectionStats(r.collection_id);
    return itemShape(r, {
      owner: owner ? { id: Number(owner.id), username: owner.username, displayName: owner.display_name } : null,
      mine: viewerId != null && r.owner_id === viewerId,
      listing: listing ? { id: listing.id, price: Number(listing.price), sellerId: listing.seller_id == null ? null : Number(listing.seller_id), primary: listing.seller_id == null } : null,
      history: hist.map((h) => ({ kind: h.kind, from: h.from_name || null, to: h.to_name || null, price: h.price == null ? null : Number(h.price), at: h.created_at })),
      priceHistory: sales.map((s) => ({ price: Number(s.price), at: s.closed_at })), stats: st,
    });
  }
  async function collectionStats(collectionId) {
    const s = await db.get(`SELECT COUNT(*) AS n, MIN(l.price) AS mn, MAX(l.price) AS mx, AVG(l.price) AS av FROM nft_listings l JOIN nft_items i ON i.id = l.item_id WHERE i.collection_id = ? AND l.status = 'sold'`, [collectionId]);
    const f = await db.get(`SELECT MIN(l.price) AS floor FROM nft_listings l JOIN nft_items i ON i.id = l.item_id WHERE i.collection_id = ? AND l.status = 'active'`, [collectionId]);
    return { sales: Number(s.n), min: s.mn == null ? null : Number(s.mn), max: s.mx == null ? null : Number(s.mx), avg: s.av == null ? null : Math.round(Number(s.av) * 100) / 100, floor: f.floor == null ? null : Number(f.floor) };
  }

  /** Покупка: всё в одной транзакции. Защита от двойной покупки — захват объявления условным UPDATE (status = 'active'). */
  /** Когда NFT меняет владельца, он больше не может быть фоном профиля прежнего владельца. */
  async function clearCovers(t, userId, itemId) {
    if (userId == null) return;
    const u = await t.get('SELECT cover_json FROM users WHERE id = ?', [userId]);
    if (!u?.cover_json) return;
    const c = parse(u.cover_json, null); if (!c) return;
    let ch = false;
    for (const k of ['profile', 'name']) if (c[k]?.kind === 'nft' && c[k].ref === itemId) { delete c[k]; ch = true; }
    if (ch) await t.run('UPDATE users SET cover_json = ? WHERE id = ?', [Object.keys(c).length ? JSON.stringify(c) : null, userId]);
  }
  async function buy(buyerId, listingId, { idemKey } = {}) {
    const s = await gvam.requireOpen('market');
    const ik = idemKey ? 'nftbuy:' + String(idemKey).slice(0, 80) : null;
    const lst0 = await db.get('SELECT * FROM nft_listings WHERE id = ?', [String(listingId)]);
    if (!lst0) throw new HttpError(404, 'Объявление не найдено.');
    if (ik) { const dup = await db.get('SELECT * FROM gvam_transactions WHERE user_id = ? AND idem_key = ?', [buyerId, ik]); if (dup) return { duplicate: true, itemId: lst0.item_id }; }
    const res = await db.tx(async (t) => {
      const lst = await t.get('SELECT * FROM nft_listings WHERE id = ?', [String(listingId)]);
      if (!lst || lst.status !== 'active') throw new HttpError(409, 'Этот NFT уже продан или снят с продажи.', undefined, 'not_available');
      if (lst.seller_id != null && Number(lst.seller_id) === buyerId) throw new HttpError(400, 'Нельзя купить собственный NFT.');
      const price = Number(lst.price);
      const fee = lst.seller_id == null ? 0 : Math.floor((price * s.fee_market_bp) / 10000);
      const claim = await t.run(`UPDATE nft_listings SET status = 'sold', buyer_id = ?, fee = ?, closed_at = ? WHERE id = ? AND status = 'active'`, [buyerId, fee, nowIso(), lst.id]);
      if (!claim.changes) throw new HttpError(409, 'Этот NFT уже продан или снят с продажи.', undefined, 'not_available');
      const own = lst.seller_id == null
        ? await t.run('UPDATE nft_items SET owner_id = ?, featured = 0, updated_at = ? WHERE id = ? AND owner_id IS NULL', [buyerId, nowIso(), lst.item_id])
        : await t.run('UPDATE nft_items SET owner_id = ?, featured = 0, updated_at = ? WHERE id = ? AND owner_id = ?', [buyerId, nowIso(), lst.item_id, lst.seller_id]);
      if (!own.changes) throw new HttpError(409, 'Владелец NFT изменился. Покупка отменена.', undefined, 'not_available');
      await gvam.apply(t, { userId: buyerId, kind: 'nft_buy', amount: price, direction: -1, refType: 'nft', refId: lst.item_id, idemKey: ik });
      if (lst.seller_id != null) await gvam.apply(t, { userId: Number(lst.seller_id), kind: 'nft_sale', amount: price - fee, direction: 1, refType: 'nft', refId: lst.item_id });
      await t.run('UPDATE gvam_market SET nft_flow = nft_flow + ?, fees_gvam = fees_gvam + ?, burned_gvam = burned_gvam + ? WHERE id = 1', [price, lst.seller_id == null ? price : fee, lst.seller_id == null ? price : fee]);
      await clearCovers(t, lst.seller_id, lst.item_id);
      await t.run('INSERT INTO nft_owner_history (item_id, from_user, to_user, kind, price, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [lst.item_id, lst.seller_id, buyerId, lst.seller_id == null ? 'primary' : 'sale', price, lst.id, nowIso()]);
      return { itemId: lst.item_id, price, fee, sellerId: lst.seller_id == null ? null : Number(lst.seller_id) };
    });
    hub.emit([buyerId, ...(res.sellerId ? [res.sellerId] : [])], { t: 'wallet' });
    if (res.sellerId) hub.emit([res.sellerId], { t: 'nft_sold', itemId: res.itemId, price: res.price });
    return { duplicate: false, ...res };
  }
  async function list(userId, itemId, price) {
    await gvam.requireOpen('market');
    price = money(price);
    return db.tx(async (t) => {
      const it = await t.get('SELECT * FROM nft_items WHERE id = ?', [String(itemId)]);
      if (!it || it.owner_id == null || Number(it.owner_id) !== userId) throw new HttpError(403, 'Этот NFT вам не принадлежит.');
      const id = crypto.randomUUID();
      try { await t.run('INSERT INTO nft_listings (id, item_id, seller_id, price, status, fee, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)', [id, it.id, userId, price, 'active', nowIso()]); }
      catch { throw new HttpError(409, 'Этот NFT уже выставлен на продажу.'); }
      await t.run('INSERT INTO nft_owner_history (item_id, from_user, to_user, kind, price, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [it.id, userId, userId, 'listed', price, id, nowIso()]);
      return { id, itemId: it.id, price };
    });
  }
  async function cancel(userId, listingId) {
    const r = await db.run(`UPDATE nft_listings SET status = 'cancelled', closed_at = ? WHERE id = ? AND seller_id = ? AND status = 'active'`, [nowIso(), String(listingId), userId]);
    if (!r.changes) throw new HttpError(404, 'Активное объявление не найдено.');
    return { ok: true };
  }
  async function giftItem(fromId, toId, itemId) {
    if (fromId === toId) throw bad('Нельзя передать NFT самому себе.');
    const to = await db.get(`SELECT id FROM users WHERE id = ? AND deleted_at IS NULL AND status = 'active'`, [toId]);
    if (!to) throw new HttpError(404, 'Получатель не найден.');
    await db.tx(async (t) => {
      const act = await t.get(`SELECT id FROM nft_listings WHERE item_id = ? AND status = 'active'`, [String(itemId)]);
      if (act) throw new HttpError(409, 'Сначала снимите NFT с продажи.');
      const up = await t.run('UPDATE nft_items SET owner_id = ?, featured = 0, updated_at = ? WHERE id = ? AND owner_id = ?', [toId, nowIso(), String(itemId), fromId]);
      if (!up.changes) throw new HttpError(403, 'Этот NFT вам не принадлежит.');
      await clearCovers(t, fromId, String(itemId));
      await t.run('INSERT INTO nft_owner_history (item_id, from_user, to_user, kind, price, created_at) VALUES (?, ?, ?, ?, NULL, ?)', [String(itemId), fromId, toId, 'transfer', nowIso()]);
    });
    hub.emit([toId], { t: 'nft_received', itemId });
    return { ok: true };
  }
  async function setFeatured(userId, itemId, on) {
    if (on) { const n = await db.get('SELECT COUNT(*) AS n FROM nft_items WHERE owner_id = ? AND featured = 1', [userId]); if (Number(n.n) >= 6) throw new HttpError(409, 'В избранном может быть не больше 6 NFT.'); }
    const r = await db.run('UPDATE nft_items SET featured = ? WHERE id = ? AND owner_id = ?', [on ? 1 : 0, String(itemId), userId]);
    if (!r.changes) throw new HttpError(403, 'Этот NFT вам не принадлежит.');
  }
  /** Коллекция пользователя. Чужую смотреть можно только если владелец не скрыл её (wallet_security.nft_public). */
  async function ofUser(ownerId, viewerId) {
    if (viewerId !== ownerId) { const ws = await db.get('SELECT nft_public FROM wallet_security WHERE user_id = ?', [ownerId]); if (ws && !Number(ws.nft_public)) return { hidden: true, items: [] }; }
    const rows = await db.all(`${ITEM_SQL} WHERE i.owner_id = ? ORDER BY i.featured DESC, i.updated_at DESC LIMIT 300`, [ownerId]);
    const ids = new Set((await db.all(`SELECT item_id FROM nft_listings WHERE status = 'active' AND seller_id = ?`, [ownerId])).map((x) => x.item_id));
    return { hidden: false, items: rows.map((r) => itemShape(r, { listed: ids.has(r.id) })) };
  }
  async function myListings(userId) {
    const rows = await db.all(`SELECT l.id AS listing_id, l.price, i.*, c.name AS coll_name, c.slug AS coll_slug, c.supply AS coll_supply, c.image_id AS coll_image, c.art_kind AS coll_art_kind FROM nft_listings l JOIN nft_items i ON i.id = l.item_id JOIN nft_collections c ON c.id = i.collection_id WHERE l.seller_id = ? AND l.status = 'active' ORDER BY l.created_at DESC`, [userId]);
    return rows.map((r) => itemShape(r, { listing: { id: r.listing_id, price: Number(r.price) } }));
  }
  async function salesFeed(limit = 20) {
    const rows = await db.all(`SELECT l.price, l.closed_at, i.id AS item_id, i.number, i.rarity, c.name AS coll_name FROM nft_listings l JOIN nft_items i ON i.id = l.item_id JOIN nft_collections c ON c.id = i.collection_id WHERE l.status = 'sold' ORDER BY l.closed_at DESC LIMIT ?`, [limit]);
    return rows.map((r) => ({ itemId: r.item_id, number: Number(r.number), rarity: r.rarity, collection: r.coll_name, price: Number(r.price), at: r.closed_at }));
  }
  async function adminReturnToTreasury(actor, itemId, reason) {
    // Принудительное изъятие NFT — только владелец по отдельному праву, с причиной; всё пишется в журнал владельцев и аудит.
    if (!reason || String(reason).trim().length < 5) throw bad('Укажите причину (не короче 5 символов).');
    const it = await db.get('SELECT * FROM nft_items WHERE id = ?', [String(itemId)]);
    if (!it) throw new HttpError(404, 'NFT не найден.');
    await db.tx(async (t) => {
      await t.run(`UPDATE nft_listings SET status = 'cancelled', closed_at = ? WHERE item_id = ? AND status = 'active'`, [nowIso(), it.id]);
      await clearCovers(t, it.owner_id, it.id);
      await t.run('UPDATE nft_items SET owner_id = NULL, featured = 0, updated_at = ? WHERE id = ?', [nowIso(), it.id]);
      await t.run('INSERT INTO nft_owner_history (item_id, from_user, to_user, kind, price, ref_id, created_at) VALUES (?, ?, NULL, ?, NULL, ?, ?)', [it.id, it.owner_id, 'admin_return', String(actor.id), nowIso()]);
    });
    await audit({ actor: actor.id, event: 'nft.admin_return', target: it.id, meta: { from: it.owner_id }, reason: String(reason).slice(0, 300) });
  }
  /** Предпросмотр будущей коллекции без записи в БД (те же функции, что при публикации, но с пробным сидом). */
  function preview(c, count = 12) {
    const seed = Number(c.seed) || 12345, weights = c.weights || RARITY_WEIGHTS, start = c.startNumber || 1, supply = Math.min(Number(c.supply) || 1, MAX_SUPPLY);
    const rnd = prng(seed ^ 0x9e3779b9), items = [], dist = Object.fromEntries(NFT_RARITIES.map((r) => [r, 0]));
    for (let i = 0; i < supply; i++) {
      const rarity = pickRarity(rnd, weights); dist[rarity]++;
      if (i < count) items.push({ number: start + i, rarity, attrs: genAttrs(seed, start + i, rarity, weights), price: Math.max(1, Math.round((Number(c.basePrice) || 10) * RARITY_MULT[rarity])) });
    }
    return { seed, items, distribution: dist };
  }
  return { preview, createCollection, updateCollection, getCollection, listCollections, publishCollection, setCollectionStatus, deleteDraft, browse, itemDetail, collectionStats, buy, list, cancel, giftItem, setFeatured, ofUser, myListings, salesFeed, adminReturnToTreasury, itemShape };
}
