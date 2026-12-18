import crypto from 'node:crypto';
import { HttpError, bad, nowIso } from './util.js';
import * as v from './validators.js';

/**
 * Юзернеймы как активы. Ценность зависит от длины: короткие имена редкие.
 *   3 символа — legendary, 4 — epic, 5 — rare, остальные — обычные.
 * Свободное короткое имя (≤4 символов) можно занять только за GVAM (claim). Имя можно сменить бесплатно (не чаще раза в сутки),
 * освободившееся имя 7 дней закреплено за прежним владельцем (защита от подмены). Свой ник можно выставить на рынок: после продажи
 * у продавца автоматически появляется временное имя вида user<id>, которое он потом меняет.
 */
export const TIERS = [[3, 'legendary', 500], [4, 'epic', 150], [5, 'rare', 0]];
export const tierOf = (name) => { for (const [n, t, p] of TIERS) if (name.length <= n) return { tier: t, claimPrice: p }; return { tier: 'common', claimPrice: 0 }; };
const HOLD_MS = 7 * 86400_000;
const CHANGE_GAP_MS = 24 * 3600_000;

export function createUsernames({ db, hub, audit, gvam, sessions }) {
  async function check(userId, raw) {
    const name = v.username(raw);
    const lc = name.toLowerCase();
    const taken = await db.get('SELECT id FROM users WHERE username_lc = ?', [lc]);
    if (taken && taken.id !== userId) return { name, available: false, reason: 'taken', ...tierOf(name) };
    const held = await db.get(`SELECT user_id FROM username_history WHERE username_lc = ? AND released_at > ? ORDER BY id DESC LIMIT 1`, [lc, new Date(Date.now() - HOLD_MS).toISOString()]);
    if (held && held.user_id !== userId && !taken) return { name, available: false, reason: 'held', ...tierOf(name) };
    const lst = await db.get(`SELECT id, price FROM username_listings WHERE username_lc = ? AND status = 'active'`, [lc]);
    return { name, available: !taken, reason: taken ? 'own' : null, listing: lst ? { id: lst.id, price: Number(lst.price) } : null, ...tierOf(name) };
  }
  async function change(userId, raw) {
    const c = await check(userId, raw);
    if (c.reason === 'own') throw bad('Это ваше текущее имя.', 'username');
    if (!c.available) throw new HttpError(409, c.reason === 'held' ? 'Это имя недавно освободилось и временно закреплено за прежним владельцем.' : 'Имя уже занято.', 'username');
    if (c.claimPrice > 0) throw new HttpError(402, `Короткое имя «${c.name}» (${c.tier}) занимается за ${c.claimPrice} GVAM — используйте покупку имени в кошельке.`, 'username', 'claim_required', { price: c.claimPrice });
    const me = await db.get('SELECT username, username_changed_at FROM users WHERE id = ?', [userId]);
    if (me.username_changed_at && Date.now() - Date.parse(me.username_changed_at) < CHANGE_GAP_MS) throw new HttpError(429, 'Имя можно менять не чаще раза в сутки.', 'username');
    await rename(db, userId, c.name, 'change');
    await audit({ actor: userId, event: 'username.change', target: userId, old: me.username, next: c.name });
    hub.emit([userId], { t: 'refresh_me' });
    return { username: c.name };
  }
  async function rename(t, userId, name, reason) {
    const cur = await t.get('SELECT username, username_lc FROM users WHERE id = ?', [userId]);
    await t.run('INSERT INTO username_history (user_id, username_lc, released_at, reason) VALUES (?, ?, ?, ?)', [userId, cur.username_lc, nowIso(), reason]);
    try { await t.run('UPDATE users SET username = ?, username_lc = ?, username_changed_at = ? WHERE id = ?', [name, name.toLowerCase(), nowIso(), userId]); }
    catch { throw new HttpError(409, 'Имя уже занято.', 'username'); }
  }
  async function browse({ q, sort = 'price_asc', limit = 40 } = {}) {
    const w = [`l.status = 'active'`], p = [];
    if (q) { w.push(`l.username_lc LIKE ? ESCAPE '\\'`); p.push('%' + String(q).toLowerCase().replace(/^@/, '').slice(0, 24).replace(/[\\%_]/g, (m) => '\\' + m) + '%'); }
    const order = { price_asc: 'l.price ASC', price_desc: 'l.price DESC', short: 'LENGTH(l.username) ASC, l.price ASC', new: 'l.created_at DESC' }[sort] || 'l.price ASC';
    const rows = await db.all(`SELECT l.* FROM username_listings l WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT ?`, [...p, Math.min(Number(limit) || 40, 100)]);
    return rows.map((l) => ({ id: l.id, username: l.username, price: Number(l.price), sellerId: Number(l.seller_id), ...tierOf(l.username) }));
  }
  async function mine(userId) {
    const u = await db.get('SELECT username, username_changed_at FROM users WHERE id = ?', [userId]);
    const l = await db.get(`SELECT id, price FROM username_listings WHERE seller_id = ? AND status = 'active'`, [userId]);
    return { username: u.username, ...tierOf(u.username), changedAt: u.username_changed_at, listing: l ? { id: l.id, price: Number(l.price) } : null, tiers: TIERS.map(([n, t, p]) => ({ maxLen: n, tier: t, claimPrice: p })) };
  }
  async function cancel(userId, id) {
    const r = await db.run(`UPDATE username_listings SET status = 'cancelled', closed_at = ? WHERE id = ? AND seller_id = ? AND status = 'active'`, [nowIso(), String(id), userId]);
    if (!r.changes) throw new HttpError(404, 'Активное объявление не найдено.');
  }
  // ---- интерфейс для кошелька (подтверждение + PIN)
  async function build(uid, op, p) {
    if (op === 'username_list') {
      const price = Number(p.price);
      if (!Number.isInteger(price) || price < 1 || price > 10_000_000) throw bad('Цена: целое число GVAM от 1 до 10 000 000.');
      const me = await db.get('SELECT username FROM users WHERE id = ?', [uid]);
      if (/^user\d+$/i.test(me.username)) throw bad('Это временное имя продавать нельзя.');
      const s = await gvam.settings();
      const fee = Math.floor((price * s.fee_market_bp) / 10000);
      return { params: { price }, value: price, summary: { title: `Продажа имени @${me.username}`, lines: [['Имя', `@${me.username} (${tierOf(me.username).tier})`], ['Цена', `${price} GVAM`], ['Комиссия', `${fee} GVAM`], ['Вы получите', `${price - fee} GVAM`], ['После продажи', 'ваше имя станет временным user<ID> — позже его можно сменить']], total: `${price} GVAM`, irreversible: false } };
    }
    if (p.claim) { // занять свободное короткое имя
      const c = await check(uid, p.claim);
      if (!c.available || c.reason === 'own') throw new HttpError(409, 'Имя недоступно.');
      if (c.listing) throw new HttpError(409, 'Это имя продаётся на рынке — купите его там.');
      if (!c.claimPrice) throw bad('Это имя можно сменить бесплатно в профиле.');
      return { params: { claim: c.name }, value: c.claimPrice, summary: { title: `Занять имя @${c.name}`, lines: [['Редкость', c.tier], ['Цена', `${c.claimPrice} GVAM`]], total: `${c.claimPrice} GVAM`, irreversible: true } };
    }
    const l = await db.get(`SELECT * FROM username_listings WHERE id = ? AND status = 'active'`, [String(p.listingId)]);
    if (!l) throw new HttpError(409, 'Имя уже продано или снято с продажи.');
    if (Number(l.seller_id) === uid) throw bad('Нельзя купить своё имя.');
    return { params: { listingId: l.id }, value: Number(l.price), summary: { title: `Покупка имени @${l.username}`, lines: [['Редкость', tierOf(l.username).tier], ['Цена', `${l.price} GVAM`], ['Ваше текущее имя', 'будет освобождено и закреплено за вами 7 дней']], total: `${l.price} GVAM`, irreversible: true } };
  }
  async function execute(uid, op, p, idem) {
    await gvam.requireOpen('market');
    if (op === 'username_list') {
      const me = await db.get('SELECT username FROM users WHERE id = ?', [uid]);
      const id = crypto.randomUUID();
      try { await db.run(`INSERT INTO username_listings (id, seller_id, username, username_lc, price, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)`, [id, uid, me.username, me.username.toLowerCase(), p.price, nowIso()]); }
      catch { throw new HttpError(409, 'Это имя уже выставлено.'); }
      return { id };
    }
    const s = await gvam.settings();
    if (p.claim) {
      const c = await check(uid, p.claim);
      if (!c.available || c.reason === 'own' || !c.claimPrice) throw new HttpError(409, 'Имя недоступно.');
      await db.tx(async (t) => {
        await gvam.apply(t, { userId: uid, kind: 'username_claim', amount: c.claimPrice, direction: -1, refType: 'username', refId: c.name, idemKey: 'unc:' + idem });
        await t.run('UPDATE gvam_market SET fees_gvam = fees_gvam + ?, burned_gvam = burned_gvam + ? WHERE id = 1', [c.claimPrice, c.claimPrice]);
        await rename(t, uid, c.name, 'claim');
      });
      hub.emit([uid], { t: 'refresh_me' });
      return { username: c.name };
    }
    const res = await db.tx(async (t) => {
      const l = await t.get(`SELECT * FROM username_listings WHERE id = ?`, [String(p.listingId)]);
      if (!l || l.status !== 'active') throw new HttpError(409, 'Имя уже продано или снято с продажи.');
      if (Number(l.seller_id) === uid) throw bad('Нельзя купить своё имя.');
      const claim = await t.run(`UPDATE username_listings SET status = 'sold', buyer_id = ?, closed_at = ? WHERE id = ? AND status = 'active'`, [uid, nowIso(), l.id]);
      if (!claim.changes) throw new HttpError(409, 'Имя уже продано.');
      const seller = await t.get('SELECT username_lc FROM users WHERE id = ?', [l.seller_id]);
      if (!seller || seller.username_lc !== l.username_lc) throw new HttpError(409, 'Продавец уже сменил это имя.');
      const price = Number(l.price), fee = Math.floor((price * s.fee_market_bp) / 10000);
      await gvam.apply(t, { userId: uid, kind: 'username_buy', amount: price, direction: -1, refType: 'username', refId: l.username, idemKey: 'unb:' + idem });
      await gvam.apply(t, { userId: Number(l.seller_id), kind: 'username_sale', amount: price - fee, direction: 1, refType: 'username', refId: l.username });
      await t.run('UPDATE gvam_market SET nft_flow = nft_flow + ?, fees_gvam = fees_gvam + ?, burned_gvam = burned_gvam + ? WHERE id = 1', [price, fee, fee]);
      // 1) продавец получает временное имя, 2) покупатель освобождает своё и занимает купленное
      await t.run('UPDATE users SET username = ?, username_lc = ?, username_changed_at = ? WHERE id = ?', [`user${l.seller_id}`, `user${l.seller_id}`, nowIso(), l.seller_id]);
      await t.run('INSERT INTO username_history (user_id, username_lc, released_at, reason) VALUES (?, ?, ?, ?)', [l.seller_id, l.username_lc, nowIso(), 'sold']);
      await rename(t, uid, l.username, 'bought');
      return { username: l.username, sellerId: Number(l.seller_id), price };
    });
    await audit({ actor: uid, event: 'username.buy', target: res.sellerId, meta: { username: res.username, price: res.price } });
    hub.emit([uid, res.sellerId], { t: 'refresh_me' });
    return { username: res.username };
  }
  return { check, change, browse, mine, cancel, build, execute, tierOf };
}
