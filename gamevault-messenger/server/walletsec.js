import crypto from 'node:crypto';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import { HttpError, bad, nowIso } from './util.js';

const scrypt = promisify(crypto.scrypt);
const TTL_MS = 3 * 60_000;           // подтверждение живёт 3 минуты
const HOLD_MIN_VALUE = 200;           // после смены/сброса PIN крупные операции задерживаются
const PIN_HOLD_MS = 24 * 3600_000;
const LOCK_AFTER = 5;
const WEAK = new Set(['000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888', '999999', '123456', '654321', '121212', '112233', '123123', '012345', '123321']);
export const OPS = ['exchange', 'nft_buy', 'nft_list', 'nft_gift', 'username_buy', 'username_list'];

/**
 * Защита кошелька. PIN — отдельный от пароля, хранится только как scrypt-хеш с солью и «перцем» из секрета сервера.
 * Каждая денежная операция проходит двухшаговое подтверждение: prepare (сервер сам считает сумму/комиссию/получателя и запоминает) → execute (нужен PIN).
 * Подтверждение одноразовое (повтор невозможен), живёт 3 минуты, параметры подменить нельзя — исполняется то, что сохранено на сервере.
 * Один лишь PIN не защита: нужна ещё действующая сессия; после 5 неверных вводов — блокировка с нарастающей паузой; можно заморозить кошелёк.
 */
export function createWalletSec({ db, cfg, hub, audit, gvam, nft, economy, market2 }) {
  const pepper = cfg.secret;
  const hashPin = async (uid, pin) => {
    const salt = crypto.randomBytes(16);
    const h = await scrypt(`${pin}:${pepper}:${uid}`, salt, 32);
    return `s1$${salt.toString('hex')}$${h.toString('hex')}`;
  };
  const checkHash = async (uid, pin, stored) => {
    const [v, saltHex, hashHex] = String(stored || '').split('$');
    if (v !== 's1') return false;
    const h = await scrypt(`${pin}:${pepper}:${uid}`, Buffer.from(saltHex, 'hex'), 32);
    const want = Buffer.from(hashHex, 'hex');
    return want.length === h.length && crypto.timingSafeEqual(want, h);
  };
  const validPin = (pin) => {
    pin = String(pin ?? '');
    if (!/^\d{6}$/.test(pin)) throw bad('PIN — ровно 6 цифр.', 'pin');
    if (WEAK.has(pin)) throw bad('Слишком простой PIN. Выберите другой.', 'pin');
    return pin;
  };
  async function row(uid) { return db.get('SELECT * FROM wallet_security WHERE user_id = ?', [uid]); }
  async function ensure(uid) {
    await db.run('INSERT INTO wallet_security (user_id, updated_at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING', [uid, nowIso()]);
    return row(uid);
  }
  const shape = (r) => ({
    pinSet: !!r.pin_hash, frozen: !!Number(r.frozen), frozenByStaff: !!r.frozen_by, lockedUntil: r.locked_until && Date.parse(r.locked_until) > Date.now() ? r.locked_until : null,
    holdUntil: r.hold_until && Date.parse(r.hold_until) > Date.now() ? r.hold_until : null, autoLockMin: Number(r.auto_lock_min), hideBalance: !!Number(r.hide_balance), nftPublic: !!Number(r.nft_public), pinSetAt: r.pin_set_at,
  });
  async function status(uid) { return shape(await ensure(uid)); }

  async function verifyPin(uid, pin) {
    const r = await ensure(uid);
    if (!r.pin_hash) throw new HttpError(428, 'Сначала задайте PIN кошелька.', undefined, 'pin_required');
    if (r.locked_until && Date.parse(r.locked_until) > Date.now()) throw new HttpError(423, 'Слишком много неверных попыток. Попробуйте позже.', undefined, 'pin_locked', { lockedUntil: r.locked_until });
    const ok = /^\d{6}$/.test(String(pin ?? '')) && (await checkHash(uid, String(pin), r.pin_hash));
    if (!ok) {
      const failed = Number(r.failed_count) + 1;
      let lock = null;
      if (failed >= LOCK_AFTER) lock = new Date(Date.now() + Math.min(24 * 60, 5 * 2 ** (failed - LOCK_AFTER)) * 60_000).toISOString();
      await db.run('UPDATE wallet_security SET failed_count = ?, locked_until = ?, updated_at = ? WHERE user_id = ?', [failed, lock, nowIso(), uid]);
      if (lock) await audit({ actor: uid, event: 'wallet.pin.locked', target: uid, meta: { failed } });
      throw new HttpError(403, lock ? 'Неверный PIN. Кошелёк временно заблокирован.' : `Неверный PIN. Осталось попыток: ${LOCK_AFTER - failed}.`, 'pin', 'bad_pin', { left: Math.max(0, LOCK_AFTER - failed), lockedUntil: lock });
    }
    if (Number(r.failed_count) || r.locked_until) await db.run('UPDATE wallet_security SET failed_count = 0, locked_until = NULL WHERE user_id = ?', [uid]);
    return r;
  }

  async function setPin(uid, { pin, pin2, oldPin }) {
    pin = validPin(pin);
    if (pin !== String(pin2 ?? '')) throw bad('PIN и подтверждение не совпадают.', 'pin2');
    const r = await ensure(uid);
    const changing = !!r.pin_hash;
    if (changing) await verifyPin(uid, oldPin);
    const h = await hashPin(uid, pin);
    await db.run('UPDATE wallet_security SET pin_hash = ?, pin_set_at = ?, failed_count = 0, locked_until = NULL, hold_until = ?, updated_at = ? WHERE user_id = ?', [h, nowIso(), changing ? new Date(Date.now() + PIN_HOLD_MS).toISOString() : null, nowIso(), uid]);
    await audit({ actor: uid, event: changing ? 'wallet.pin.change' : 'wallet.pin.create', target: uid });
    hub.emit([uid], { t: 'wallet', note: changing ? 'pin_changed' : 'pin_created' });
    return status(uid);
  }
  /** Сброс PIN: нужен пароль аккаунта. После сброса крупные операции задерживаются на 24 часа (защита от захвата сессии). */
  async function resetPin(uid, password) {
    const u = await db.get('SELECT password_hash FROM users WHERE id = ?', [uid]);
    if (!u?.password_hash || !password || !(await bcrypt.compare(String(password), u.password_hash))) throw new HttpError(403, 'Неверный пароль.', 'password');
    await ensure(uid);
    await db.run(`UPDATE wallet_security SET pin_hash = NULL, pin_set_at = NULL, failed_count = 0, locked_until = NULL, hold_until = ?, updated_at = ? WHERE user_id = ?`, [new Date(Date.now() + PIN_HOLD_MS).toISOString(), nowIso(), uid]);
    await db.run(`UPDATE wallet_confirmations SET status = 'cancelled', finished_at = ? WHERE user_id = ? AND status = 'pending'`, [nowIso(), uid]);
    await audit({ actor: uid, event: 'wallet.pin.reset', target: uid });
    hub.emit([uid], { t: 'wallet', note: 'pin_reset' });
    return status(uid);
  }
  async function freeze(uid, on, { pin, byStaff = null } = {}) {
    const r = await ensure(uid);
    if (on) {
      await db.run('UPDATE wallet_security SET frozen = 1, frozen_by = ?, updated_at = ? WHERE user_id = ?', [byStaff, nowIso(), uid]);
      await db.run(`UPDATE wallet_confirmations SET status = 'cancelled', finished_at = ? WHERE user_id = ? AND status = 'pending'`, [nowIso(), uid]);
    } else {
      if (r.frozen_by && !byStaff) throw new HttpError(403, 'Кошелёк заморожен администрацией. Обратитесь в поддержку.');
      if (!byStaff) await verifyPin(uid, pin);
      await db.run('UPDATE wallet_security SET frozen = 0, frozen_by = NULL, updated_at = ? WHERE user_id = ?', [nowIso(), uid]);
    }
    await audit({ actor: byStaff || uid, event: on ? 'wallet.freeze' : 'wallet.unfreeze', target: uid });
    hub.emit([uid], { t: 'wallet', note: on ? 'frozen' : 'unfrozen' });
    return status(uid);
  }
  async function prefs(uid, b) {
    await ensure(uid);
    const sets = [], vals = [];
    if (b.autoLockMin !== undefined) { const n = Number(b.autoLockMin); if (!Number.isInteger(n) || n < 1 || n > 60) throw bad('Автоблокировка: от 1 до 60 минут.'); sets.push('auto_lock_min = ?'); vals.push(n); }
    if (b.hideBalance !== undefined) { sets.push('hide_balance = ?'); vals.push(b.hideBalance ? 1 : 0); }
    if (b.nftPublic !== undefined) { sets.push('nft_public = ?'); vals.push(b.nftPublic ? 1 : 0); }
    if (sets.length) await db.run(`UPDATE wallet_security SET ${sets.join(', ')}, updated_at = ? WHERE user_id = ?`, [...vals, nowIso(), uid]);
    return status(uid);
  }

  // ---------- подтверждения операций ----------
  /** Сервер сам строит сводку — клиентские «сумма/получатель» в расчёт не берутся. */
  async function build(uid, op, p) {
    if (op === 'exchange') {
      const q = await gvam.quote(p.dir, p.gvam);
      const buy = q.dir === 'buy';
      return { params: { dir: q.dir, gvam: q.gvam }, rate_e4: q.rateE4, value: q.gvam, summary: {
        title: buy ? 'Покупка GVAM за GVC' : 'Продажа GVAM за GVC',
        lines: [['Количество', `${q.gvam} GVAM`], ['Курс', `1 GVAM = ${q.rate} GVC`], ['Сумма по курсу', `${q.gross} GVC`], ['Комиссия', `${q.fee} GVC (${q.feeBp / 100}%)`], [buy ? 'К оплате' : 'Вы получите', `${q.total} GVC`]],
        total: `${q.total} GVC`, irreversible: true } };
    }
    if (op === 'nft_buy') {
      const l = await db.get(`SELECT l.*, i.number, i.rarity, c.name AS cname FROM nft_listings l JOIN nft_items i ON i.id = l.item_id JOIN nft_collections c ON c.id = i.collection_id WHERE l.id = ? AND l.status = 'active'`, [String(p.listingId)]);
      if (!l) throw new HttpError(409, 'Этот NFT уже продан или снят с продажи.');
      if (l.seller_id != null && Number(l.seller_id) === uid) throw bad('Нельзя купить собственный NFT.');
      const s = await gvam.settings();
      const fee = l.seller_id == null ? 0 : Math.floor((Number(l.price) * s.fee_market_bp) / 10000);
      return { params: { listingId: l.id }, value: Number(l.price), summary: { title: `Покупка NFT: ${l.cname} #${l.number}`, lines: [['Редкость', l.rarity], ['Цена', `${l.price} GVAM`], ['Комиссия продавца (удерживается с него)', `${fee} GVAM`]], total: `${l.price} GVAM`, irreversible: true } };
    }
    if (op === 'nft_list') {
      const price = Number(p.price);
      if (!Number.isInteger(price) || price < 1 || price > 10_000_000) throw bad('Цена: целое число GVAM от 1 до 10 000 000.');
      const it = await db.get(`SELECT i.id, i.number, c.name AS cname FROM nft_items i JOIN nft_collections c ON c.id = i.collection_id WHERE i.id = ? AND i.owner_id = ?`, [String(p.itemId), uid]);
      if (!it) throw new HttpError(403, 'Этот NFT вам не принадлежит.');
      const s = await gvam.settings();
      const fee = Math.floor((price * s.fee_market_bp) / 10000);
      return { params: { itemId: it.id, price }, value: price, summary: { title: `Продажа NFT: ${it.cname} #${it.number}`, lines: [['Цена', `${price} GVAM`], ['Комиссия рынка', `${fee} GVAM (${s.fee_market_bp / 100}%)`], ['Вы получите при продаже', `${price - fee} GVAM`]], total: `${price} GVAM`, irreversible: false } };
    }
    if (op === 'nft_gift') {
      const to = await db.get(`SELECT id, username FROM users WHERE id = ? AND deleted_at IS NULL AND status = 'active'`, [Number(p.toUserId)]);
      if (!to || to.id === uid) throw bad('Получатель указан неверно.');
      const it = await db.get(`SELECT i.id, i.number, c.name AS cname FROM nft_items i JOIN nft_collections c ON c.id = i.collection_id WHERE i.id = ? AND i.owner_id = ?`, [String(p.itemId), uid]);
      if (!it) throw new HttpError(403, 'Этот NFT вам не принадлежит.');
      return { params: { itemId: it.id, toUserId: Number(to.id) }, value: 500, summary: { title: `Передача NFT: ${it.cname} #${it.number}`, lines: [['Получатель', `@${to.username} (#${to.id})`], ['Цена', 'бесплатно']], recipient: `@${to.username}`, total: '—', irreversible: true } };
    }
    if (op === 'username_buy' || op === 'username_list') return market2.build(uid, op, p);
    throw bad('Неизвестная операция.');
  }
  async function prepare(uid, sessionId, op, p = {}) {
    if (!OPS.includes(op)) throw bad('Неизвестная операция.');
    const r = await ensure(uid);
    if (Number(r.frozen)) throw new HttpError(423, 'Кошелёк заморожен.', undefined, 'frozen');
    if (!r.pin_hash) throw new HttpError(428, 'Сначала задайте PIN кошелька.', undefined, 'pin_required');
    await gvam.requireOpen(op === 'exchange' ? 'exchange' : 'market');
    const recent = await db.get('SELECT COUNT(*) AS n FROM wallet_confirmations WHERE user_id = ? AND created_at >= ?', [uid, new Date(Date.now() - 10 * 60_000).toISOString()]);
    if (Number(recent.n) >= 20) throw new HttpError(429, 'Слишком много операций подряд. Подождите несколько минут.', undefined, 'rate_limited');
    const b = await build(uid, op, p);
    const hold = r.hold_until && Date.parse(r.hold_until) > Date.now() && b.value >= HOLD_MIN_VALUE ? r.hold_until : null;
    await db.run(`UPDATE wallet_confirmations SET status = 'cancelled', finished_at = ? WHERE user_id = ? AND op = ? AND status = 'pending'`, [nowIso(), uid, op]); // новая заявка того же типа отменяет старую
    const id = crypto.randomUUID();
    await db.run(`INSERT INTO wallet_confirmations (id, user_id, session_id, op, payload, summary, rate_e4, status, delay_until, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      [id, uid, sessionId ?? null, op, JSON.stringify(b.params), JSON.stringify(b.summary), b.rate_e4 ?? null, hold, new Date(Date.now() + TTL_MS).toISOString(), nowIso()]);
    return { id, op, summary: b.summary, expiresAt: new Date(Date.now() + TTL_MS).toISOString(), delayUntil: hold };
  }
  async function execute(uid, sessionId, id, pin) {
    const c = await db.get('SELECT * FROM wallet_confirmations WHERE id = ? AND user_id = ?', [String(id), uid]);
    if (!c) throw new HttpError(404, 'Подтверждение не найдено.');
    if (c.session_id != null && sessionId != null && Number(c.session_id) !== Number(sessionId)) throw new HttpError(403, 'Подтверждение создано в другой сессии.');
    if (c.status !== 'pending') throw new HttpError(409, c.status === 'done' ? 'Операция уже выполнена.' : 'Подтверждение больше не действует.', undefined, 'not_pending');
    if (Date.parse(c.expires_at) < Date.now()) { await db.run(`UPDATE wallet_confirmations SET status = 'expired', finished_at = ? WHERE id = ? AND status = 'pending'`, [nowIso(), c.id]); throw new HttpError(410, 'Время подтверждения истекло. Начните заново.', undefined, 'expired'); }
    const sec = await ensure(uid);
    if (Number(sec.frozen)) throw new HttpError(423, 'Кошелёк заморожен.', undefined, 'frozen');
    if (c.delay_until && Date.parse(c.delay_until) > Date.now()) throw new HttpError(423, 'Крупная операция задержана после смены PIN. Её можно выполнить позже или отменить.', undefined, 'delayed', { delayUntil: c.delay_until });
    await verifyPin(uid, pin);
    const claim = await db.run(`UPDATE wallet_confirmations SET status = 'executing' WHERE id = ? AND status = 'pending'`, [c.id]);
    if (!claim.changes) throw new HttpError(409, 'Операция уже выполняется или выполнена.', undefined, 'not_pending');
    const p = JSON.parse(c.payload);
    try {
      let result;
      if (c.op === 'exchange') result = await gvam.executeExchange(uid, { dir: p.dir, gvam: p.gvam, quotedRateE4: Number(c.rate_e4), idemKey: c.id }, economy);
      else if (c.op === 'nft_buy') result = await nft.buy(uid, p.listingId, { idemKey: c.id });
      else if (c.op === 'nft_list') result = await nft.list(uid, p.itemId, p.price);
      else if (c.op === 'nft_gift') result = await nft.giftItem(uid, p.toUserId, p.itemId);
      else result = await market2.execute(uid, c.op, p, c.id);
      await db.run(`UPDATE wallet_confirmations SET status = 'done', result = ?, finished_at = ? WHERE id = ?`, [JSON.stringify(result).slice(0, 2000), nowIso(), c.id]);
      await audit({ actor: uid, event: 'wallet.op.' + c.op, target: c.id });
      hub.emit([uid], { t: 'wallet', note: 'op_done' });
      return { ok: true, op: c.op, result };
    } catch (e) {
      await db.run(`UPDATE wallet_confirmations SET status = 'failed', result = ?, finished_at = ? WHERE id = ?`, [String(e.message).slice(0, 300), nowIso(), c.id]);
      throw e;
    }
  }
  async function cancel(uid, id) {
    const r = await db.run(`UPDATE wallet_confirmations SET status = 'cancelled', finished_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'`, [nowIso(), String(id), uid]);
    if (!r.changes) throw new HttpError(404, 'Активное подтверждение не найдено.');
  }
  async function history(uid, limit = 30) {
    const rows = await db.all('SELECT id, op, summary, status, delay_until, created_at, finished_at FROM wallet_confirmations WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', [uid, limit]);
    return rows.map((x) => ({ id: x.id, op: x.op, summary: JSON.parse(x.summary), status: x.status, delayUntil: x.delay_until, at: x.created_at, finishedAt: x.finished_at }));
  }
  return { status, setPin, resetPin, freeze, prefs, prepare, execute, cancel, history, verifyPin };
}
