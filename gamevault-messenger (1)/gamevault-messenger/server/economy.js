import crypto from 'node:crypto';
import { HttpError, nowIso } from './util.js';
import { SEED_GIFTS } from './gifts-seed.js';

/**
 * Экономика GameVault Coins (GVC) — виртуальная валюта. Не деньги: вывода, покупки за реальные деньги и платежей нет.
 *
 * Правила безопасности:
 *  - баланс считается ТОЛЬКО на сервере и хранится в БД (не в браузере); клиент присылает лишь «что сделать»;
 *  - любое изменение баланса — внутри транзакции БД, списание атомарно: UPDATE … SET balance = balance - ? WHERE balance >= ?;
 *  - отрицательный баланс невозможен (проверка и в SQL, и CHECK в таблице);
 *  - идемпотентность: повторный запрос с тем же ключом не меняет баланс второй раз (уникальный индекс user_id + idem_key);
 *  - каждая операция пишется в economy_transactions (id, дата, сумма, тип, причина, связанный объект, баланс после).
 */
export const RARITIES = ['common', 'rare', 'epic', 'legendary', 'exclusive'];
export const GIFT_CATEGORIES = ['regular', 'holiday', 'special'];
export const ANIMS = ['pop', 'float', 'shine', 'launch', 'confetti', 'fireworks', 'spin'];
export const TX_KINDS = ['bonus', 'purchase', 'refund', 'transfer_in', 'transfer_out', 'admin_credit', 'admin_debit'];

export const SETTING_DEFAULTS = {
  enabled: '1',
  welcome_bonus: '100',
  daily_bonus: '25',
  daily_bonus_enabled: '1',
  transfers_enabled: '0',
  transfer_max: '500',
  transfer_daily_max: '1000',
  free_gifts_per_day: '5',
  gifts_per_hour: '30',
  suspicious_amount: '1000',
  suspicious_burst: '10',
  gift_message_max: '140',
};
const INT_SETTINGS = new Set(Object.keys(SETTING_DEFAULTS));

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);

export function createEconomy({ db, hub, audit, sanctions }) {
  // ---------- настройки ----------
  async function settings() {
    const rows = await db.all('SELECT key, value FROM economy_settings');
    const out = { ...SETTING_DEFAULTS };
    for (const r of rows) if (r.key in SETTING_DEFAULTS) out[r.key] = r.value;
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Number(v)]));
  }
  async function setSetting(key, value) {
    if (!INT_SETTINGS.has(key)) throw new HttpError(400, 'Неизвестная настройка.');
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new HttpError(400, 'Недопустимое значение настройки.');
    if (['enabled', 'daily_bonus_enabled', 'transfers_enabled'].includes(key) && n > 1) throw new HttpError(400, 'Значение должно быть 0 или 1.');
    if (key === 'gift_message_max' && (n < 1 || n > 300)) throw new HttpError(400, 'Длина сообщения: от 1 до 300.');
    const now = nowIso();
    const upd = await db.run('UPDATE economy_settings SET value = ?, updated_at = ? WHERE key = ?', [String(n), now, key]);
    if (!upd.changes) await db.run('INSERT INTO economy_settings (key, value, updated_at) VALUES (?, ?, ?)', [key, String(n), now]);
    return n;
  }
  async function requireEnabled() {
    const s = await settings();
    if (!s.enabled) throw new HttpError(503, 'Экономика GameVault временно отключена.');
    return s;
  }

  // ---------- ядро: изменение баланса (вызывать ТОЛЬКО внутри db.tx) ----------
  async function ensureWallet(t, userId) {
    await t.run('INSERT INTO user_wallets (user_id, balance, updated_at) VALUES (?, 0, ?) ON CONFLICT (user_id) DO NOTHING', [userId, nowIso()]);
  }

  /**
   * Применить операцию к кошельку. direction: +1 начисление, -1 списание.
   * Возвращает { tx, duplicate }. При повторе (тот же idemKey) баланс не меняется и возвращается исходная транзакция.
   */
  async function apply(t, { userId, kind, amount, direction, reason = null, refType = null, refId = null, idemKey = null, actorId = null }) {
    amount = Number(amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1_000_000_000) throw new HttpError(400, 'Сумма должна быть целым положительным числом.');
    if (idemKey) {
      const dup = await t.get('SELECT * FROM economy_transactions WHERE user_id = ? AND idem_key = ?', [userId, idemKey]);
      if (dup) return { tx: dup, duplicate: true };
    }
    await ensureWallet(t, userId);
    if (direction < 0) {
      const { changes } = await t.run(
        'UPDATE user_wallets SET balance = balance - ?, total_spent = total_spent + ?, updated_at = ? WHERE user_id = ? AND balance >= ?',
        [amount, amount, nowIso(), userId, amount]
      );
      if (!changes) throw new HttpError(402, 'Недостаточно GVC.', undefined, 'insufficient_funds');
    } else {
      await t.run('UPDATE user_wallets SET balance = balance + ?, total_earned = total_earned + ?, updated_at = ? WHERE user_id = ?', [amount, amount, nowIso(), userId]);
    }
    const w = await t.get('SELECT balance FROM user_wallets WHERE user_id = ?', [userId]);
    const tx = await t.get(
      `INSERT INTO economy_transactions (uid, user_id, kind, amount, direction, balance_after, reason, ref_type, ref_id, idem_key, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [crypto.randomUUID(), userId, kind, amount, direction < 0 ? -1 : 1, Number(w.balance), reason ? String(reason).slice(0, 300) : null, refType, refId == null ? null : String(refId), idemKey, actorId, nowIso()]
    );
    return { tx, duplicate: false };
  }

  const txShape = (r) => ({
    id: r.uid, kind: r.kind, amount: Number(r.amount), direction: Number(r.direction), balanceAfter: Number(r.balance_after),
    reason: r.reason, refType: r.ref_type, refId: r.ref_id, createdAt: r.created_at, userId: r.user_id, actorId: r.actor_id,
  });

  async function balanceOf(userId) {
    const w = await db.get('SELECT balance, total_earned, total_spent FROM user_wallets WHERE user_id = ?', [userId]);
    return w ? { balance: Number(w.balance), earned: Number(w.total_earned), spent: Number(w.total_spent) } : { balance: 0, earned: 0, spent: 0 };
  }

  /** Приветственный бонус — один раз на аккаунт (в том числе для старых аккаунтов при первом открытии кошелька). */
  async function ensureWelcome(userId) {
    const s = await settings();
    if (!s.enabled || s.welcome_bonus <= 0) { await db.tx((t) => ensureWallet(t, userId)); return; }
    await db.tx(async (t) => {
      await apply(t, { userId, kind: 'bonus', amount: s.welcome_bonus, direction: 1, reason: 'Приветственный бонус', idemKey: 'welcome' });
    });
  }

  async function claimDaily(userId) {
    const s = await requireEnabled();
    if (!s.daily_bonus_enabled || s.daily_bonus <= 0) throw new HttpError(403, 'Ежедневный бонус сейчас отключён.');
    const key = `daily:${dayKey()}`;
    const res = await db.tx((t) => apply(t, { userId, kind: 'bonus', amount: s.daily_bonus, direction: 1, reason: 'Ежедневный бонус', idemKey: key }));
    if (res.duplicate) throw new HttpError(409, 'Сегодняшний бонус уже получен. Возвращайтесь завтра!', undefined, 'already_claimed');
    return res.tx;
  }

  async function dailyState(userId) {
    const s = await settings();
    const got = await db.get('SELECT 1 AS x FROM economy_transactions WHERE user_id = ? AND idem_key = ?', [userId, `daily:${dayKey()}`]);
    return { enabled: !!(s.enabled && s.daily_bonus_enabled && s.daily_bonus > 0), amount: s.daily_bonus, claimed: !!got };
  }

  // ---------- переводы между пользователями (если включены владельцем) ----------
  async function transfer(fromId, toId, amount, { requestId = null, note = null } = {}) {
    const s = await requireEnabled();
    if (!s.transfers_enabled) throw new HttpError(403, 'Переводы GVC между пользователями отключены.');
    amount = Number(amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, 'Сумма должна быть целым положительным числом.');
    if (amount > s.transfer_max) throw new HttpError(400, `Максимальная сумма одного перевода — ${s.transfer_max} GVC.`);
    if (fromId === toId) throw new HttpError(400, 'Нельзя переводить самому себе.');
    const to = await db.get('SELECT id, status FROM users WHERE id = ?', [toId]);
    if (!to || to.status !== 'active') throw new HttpError(404, 'Получатель недоступен.');
    const blocked = await db.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', [fromId, toId, toId, fromId]);
    if (blocked) throw new HttpError(403, 'Перевод этому пользователю невозможен.');
    const idem = requestId ? `transfer:${String(requestId).slice(0, 64)}` : null;
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const out = await db.tx(async (t) => {
      const sent = await t.get(`SELECT COALESCE(SUM(amount), 0) AS n FROM economy_transactions WHERE user_id = ? AND kind = 'transfer_out' AND created_at >= ?`, [fromId, since]);
      const first = await apply(t, { userId: fromId, kind: 'transfer_out', amount, direction: -1, reason: note, refType: 'user', refId: toId, idemKey: idem && `${idem}:out` });
      if (first.duplicate) return first;
      if (Number(sent.n) + amount > s.transfer_daily_max) throw new HttpError(429, `Дневной лимит переводов — ${s.transfer_daily_max} GVC.`);
      await apply(t, { userId: toId, kind: 'transfer_in', amount, direction: 1, reason: note, refType: 'user', refId: fromId, idemKey: idem && `${idem}:in` });
      return first;
    });
    if (!out.duplicate) {
      await sanctions?.notice(toId, 'coins', { kind: 'transfer_in', amount, from: fromId });
      hub?.emit([toId], { t: 'wallet' });
      hub?.emit([fromId], { t: 'wallet' });
    }
    return { tx: out.tx, duplicate: out.duplicate };
  }

  // ---------- админские операции ----------
  async function adminAdjust({ actor, userId, amount, direction, reason, ip }) {
    const u = await db.get('SELECT id, status FROM users WHERE id = ?', [userId]);
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    const before = (await balanceOf(userId)).balance;
    const res = await db.tx((t) => apply(t, {
      userId, kind: direction < 0 ? 'admin_debit' : 'admin_credit', amount, direction, reason, refType: 'admin', refId: actor.id, actorId: actor.id,
    }));
    await audit({ actor: actor.id, event: direction < 0 ? 'economy_debit' : 'economy_credit', target: userId, ip, old: { balance: before }, next: { balance: res.tx.balance_after, amount: Number(amount) }, reason });
    await sanctions?.notice(userId, 'coins', { kind: direction < 0 ? 'admin_debit' : 'admin_credit', amount: Number(amount), reason });
    hub?.emit([userId], { t: 'wallet' });
    return res.tx;
  }

  // ---------- подарки ----------
  const giftShape = (g, { admin = false } = {}) => ({
    id: g.id, slug: g.slug, name: g.name, description: g.description, rarity: g.rarity, category: g.category,
    price: Number(g.price), art: g.art, anim: g.anim,
    imageUrl: g.image_type ? `/api/gifts/${g.id}/image?v=${encodeURIComponent(g.updated_at)}` : null,
    transferable: !!g.transferable, stockLeft: g.stock_limit == null ? null : Math.max(0, Number(g.stock_limit) - Number(g.sold_count)),
    availableFrom: g.available_from, availableUntil: g.available_until,
    ...(admin ? { enabled: !!g.enabled, adminOnly: !!g.admin_only, stockLimit: g.stock_limit, soldCount: Number(g.sold_count), sort: g.sort, createdAt: g.created_at, updatedAt: g.updated_at } : {}),
  });
  const GIFT_COLS = 'id, slug, name, description, rarity, category, price, art, anim, image_type, enabled, admin_only, transferable, stock_limit, sold_count, available_from, available_until, sort, created_at, updated_at';

  const isAvailable = (g, now = nowIso()) =>
    g.enabled && !g.admin_only && (!g.available_from || g.available_from <= now) && (!g.available_until || g.available_until >= now) &&
    (g.stock_limit == null || Number(g.sold_count) < Number(g.stock_limit));

  async function catalog({ q = '', rarity = '', category = '', free = false, sort = 'default' } = {}) {
    const rows = await db.all(`SELECT ${GIFT_COLS} FROM gifts_catalog WHERE enabled = 1 AND admin_only = 0`);
    const now = nowIso();
    const needle = String(q).trim().toLowerCase();
    let list = rows.filter((g) => isAvailable(g, now));
    if (needle) list = list.filter((g) => `${g.name} ${g.description}`.toLowerCase().includes(needle));
    if (RARITIES.includes(rarity)) list = list.filter((g) => g.rarity === rarity);
    if (GIFT_CATEGORIES.includes(category)) list = list.filter((g) => g.category === category);
    if (free) list = list.filter((g) => Number(g.price) === 0);
    const rank = (g) => RARITIES.indexOf(g.rarity);
    if (sort === 'price_asc') list.sort((a, b) => a.price - b.price || a.id - b.id);
    else if (sort === 'price_desc') list.sort((a, b) => b.price - a.price || a.id - b.id);
    else if (sort === 'rarity') list.sort((a, b) => rank(b) - rank(a) || a.id - b.id);
    else list.sort((a, b) => a.sort - b.sort || a.id - b.id);
    return list.map((g) => giftShape(g));
  }

  const ugShape = (r) => ({
    id: r.id, giftId: r.gift_id, name: r.name, description: r.description, rarity: r.rarity, category: r.category, art: r.art, anim: r.anim,
    imageUrl: r.image_type ? `/api/gifts/${r.gift_id}/image?v=${encodeURIComponent(r.g_updated)}` : null,
    price: Number(r.price), transferable: !!r.transferable,
    senderId: r.sender_id, message: r.message, source: r.source, hidden: !!r.hidden, seen: !!r.seen, receivedAt: r.received_at,
  });
  const UG_SELECT = `SELECT ug.id, ug.gift_id, ug.owner_id, ug.sender_id, ug.message, ug.source, ug.hidden, ug.seen, ug.received_at,
      g.name, g.description, g.rarity, g.category, g.art, g.anim, g.image_type, g.price, g.transferable, g.updated_at AS g_updated
    FROM user_gifts ug JOIN gifts_catalog g ON g.id = ug.gift_id`;

  async function collection(ownerId, { visibleOnly = false, q = '', rarity = '' } = {}) {
    const rows = await db.all(`${UG_SELECT} WHERE ug.owner_id = ? AND ug.revoked_at IS NULL ${visibleOnly ? 'AND ug.hidden = 0' : ''} ORDER BY ug.id DESC LIMIT 500`, [ownerId]);
    let list = rows.map(ugShape);
    const needle = String(q).trim().toLowerCase();
    if (needle) list = list.filter((g) => g.name.toLowerCase().includes(needle));
    if (RARITIES.includes(rarity)) list = list.filter((g) => g.rarity === rarity);
    return list;
  }

  const recentSends = new Map(); // requestId -> результат (защита от повторов для бесплатных подарков)

  function cleanMessage(raw, max) {
    const m = String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
    if (m.length > max) throw new HttpError(400, `Сообщение к подарку — не более ${max} символов.`);
    return m || null;
  }

  async function dmConversationId(a, b) {
    const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
    const c = await db.get('SELECT id FROM conversations WHERE dm_key = ?', [key]);
    return c ? c.id : null;
  }

  /** Отправить подарок (покупка за GVC или бесплатный). Всё — в одной транзакции БД. */
  async function sendGift(sender, { toUserId, giftId, message, requestId, assertCanMessage }) {
    const s = await requireEnabled();
    toUserId = Number(toUserId); giftId = Number(giftId);
    if (!Number.isInteger(toUserId) || !Number.isInteger(giftId)) throw new HttpError(400, 'Укажите получателя и подарок.');
    if (toUserId === sender.id) throw new HttpError(400, 'Нельзя отправить подарок самому себе.');
    const msg = cleanMessage(message, s.gift_message_max);
    const rid = requestId ? String(requestId).slice(0, 64) : null;
    if (rid && recentSends.has(`${sender.id}:${rid}`)) return recentSends.get(`${sender.id}:${rid}`);
    await assertCanMessage(db, sender.id, toUserId);

    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const cnt = await db.get(`SELECT COUNT(*) AS n FROM gift_transfers WHERE from_id = ? AND kind = 'send' AND created_at >= ?`, [sender.id, hourAgo]);
    if (Number(cnt.n) >= s.gifts_per_hour) throw new HttpError(429, 'Слишком много подарков за час. Попробуйте позже.');

    const convId = await dmConversationId(sender.id, toUserId);
    const result = await db.tx(async (t) => {
      const g = await t.get(`SELECT ${GIFT_COLS} FROM gifts_catalog WHERE id = ?`, [giftId]);
      if (!g || !isAvailable(g)) throw new HttpError(404, 'Этот подарок сейчас недоступен.');
      const price = Number(g.price);
      if (price === 0) {
        const dayStart = `${dayKey()}T00:00:00.000Z`;
        const free = await t.get(`SELECT COUNT(*) AS n FROM gift_transfers WHERE from_id = ? AND kind = 'send' AND price = 0 AND created_at >= ?`, [sender.id, dayStart]);
        if (Number(free.n) >= s.free_gifts_per_day) throw new HttpError(429, `Лимит бесплатных подарков на сегодня — ${s.free_gifts_per_day}.`);
      }
      const stock = await t.run('UPDATE gifts_catalog SET sold_count = sold_count + 1 WHERE id = ? AND (stock_limit IS NULL OR sold_count < stock_limit)', [g.id]);
      if (!stock.changes) throw new HttpError(409, 'Этот подарок закончился.');
      const now = nowIso();
      const ug = await t.get(
        `INSERT INTO user_gifts (gift_id, owner_id, sender_id, message, source, price_paid, received_at) VALUES (?, ?, ?, ?, 'send', ?, ?) RETURNING id`,
        [g.id, toUserId, sender.id, msg, price, now]
      );
      let tx = null;
      if (price > 0) {
        const r = await apply(t, { userId: sender.id, kind: 'purchase', amount: price, direction: -1, reason: `Подарок «${g.name}»`, refType: 'user_gift', refId: ug.id, idemKey: rid && `gift:${rid}`, actorId: sender.id });
        if (r.duplicate) throw new HttpError(409, 'Этот запрос уже выполнен.', undefined, 'duplicate'); // откатит вставку выше
        tx = r.tx;
      }
      await t.run(
        `INSERT INTO gift_transfers (user_gift_id, gift_id, from_id, to_id, kind, message, price, conversation_id, created_at) VALUES (?, ?, ?, ?, 'send', ?, ?, ?, ?)`,
        [ug.id, g.id, sender.id, toUserId, msg, price, convId, now]
      );
      return { id: ug.id, gift: g, price, balance: tx ? Number(tx.balance_after) : null };
    }).catch(async (e) => {
      // повтор с тем же requestId уже оплаченного подарка — вернуть прежний результат, а не ошибку
      if (e.code === 'duplicate' && rid) {
        const old = await db.get(`SELECT ref_id FROM economy_transactions WHERE user_id = ? AND idem_key = ?`, [sender.id, `gift:${rid}`]);
        if (old) return { id: Number(old.ref_id), duplicate: true };
      }
      throw e;
    });
    if (result.duplicate) return { id: result.id, duplicate: true, balance: (await balanceOf(sender.id)).balance };

    const payload = { id: result.id, giftId: result.gift.id, name: result.gift.name, art: result.gift.art, rarity: result.gift.rarity, anim: result.gift.anim,
      imageUrl: result.gift.image_type ? `/api/gifts/${result.gift.id}/image` : null };
    await sanctions?.notice(toUserId, 'gift', { ...payload, from: sender.id, message: msg });
    hub?.emit([toUserId], { t: 'gift', ...payload, from: sender.id, message: msg, convId });
    hub?.emit([sender.id, toUserId], { t: 'wallet' });
    if (convId) hub?.emit([sender.id, toUserId], { t: 'timeline', convId });
    const out = { id: result.id, balance: result.balance ?? (await balanceOf(sender.id)).balance, duplicate: false };
    if (rid) { recentSends.set(`${sender.id}:${rid}`, out); setTimeout(() => recentSends.delete(`${sender.id}:${rid}`), 120_000).unref?.(); }
    return out;
  }

  /** Передать полученный подарок другому пользователю. Владелец меняется атомарно: подарок не может принадлежать двоим. */
  async function transferGift(owner, userGiftId, toUserId, { message, assertCanMessage }) {
    const s = await requireEnabled();
    toUserId = Number(toUserId); userGiftId = Number(userGiftId);
    if (!Number.isInteger(toUserId) || !Number.isInteger(userGiftId)) throw new HttpError(400, 'Некорректные данные.');
    if (toUserId === owner.id) throw new HttpError(400, 'Нельзя передать подарок самому себе.');
    const msg = cleanMessage(message, s.gift_message_max);
    await assertCanMessage(db, owner.id, toUserId);
    const convId = await dmConversationId(owner.id, toUserId);
    const info = await db.tx(async (t) => {
      const ug = await t.get(`SELECT ug.id, ug.gift_id, ug.owner_id, ug.revoked_at, g.transferable, g.name, g.art, g.rarity, g.anim, g.image_type
          FROM user_gifts ug JOIN gifts_catalog g ON g.id = ug.gift_id WHERE ug.id = ?`, [userGiftId]);
      if (!ug || ug.owner_id !== owner.id || ug.revoked_at) throw new HttpError(404, 'Подарок не найден в вашей коллекции.');
      if (!ug.transferable) throw new HttpError(403, 'Этот подарок нельзя передавать.');
      const now = nowIso();
      const { changes } = await t.run(
        'UPDATE user_gifts SET owner_id = ?, sender_id = ?, message = ?, source = ?, hidden = 0, seen = 0, received_at = ? WHERE id = ? AND owner_id = ? AND revoked_at IS NULL',
        [toUserId, owner.id, msg, 'transfer', now, ug.id, owner.id]
      );
      if (changes !== 1) throw new HttpError(409, 'Подарок уже передан или изменён.');
      await t.run(
        `INSERT INTO gift_transfers (user_gift_id, gift_id, from_id, to_id, kind, message, price, conversation_id, created_at) VALUES (?, ?, ?, ?, 'transfer', ?, 0, ?, ?)`,
        [ug.id, ug.gift_id, owner.id, toUserId, msg, convId, now]
      );
      return ug;
    });
    const payload = { id: info.id, giftId: info.gift_id, name: info.name, art: info.art, rarity: info.rarity, anim: info.anim, imageUrl: info.image_type ? `/api/gifts/${info.gift_id}/image` : null };
    await sanctions?.notice(toUserId, 'gift', { ...payload, from: owner.id, message: msg, transferred: true });
    hub?.emit([toUserId], { t: 'gift', ...payload, from: owner.id, message: msg, convId });
    hub?.emit([owner.id, toUserId], { t: 'timeline', convId });
    return { ok: true };
  }

  async function setHidden(ownerId, userGiftId, hidden) {
    const { changes } = await db.run('UPDATE user_gifts SET hidden = ? WHERE id = ? AND owner_id = ? AND revoked_at IS NULL', [hidden ? 1 : 0, Number(userGiftId), ownerId]);
    if (!changes) throw new HttpError(404, 'Подарок не найден.');
  }

  async function adminGrant({ actor, toUserId, giftId, message, reason, ip }) {
    const u = await db.get('SELECT id, status FROM users WHERE id = ?', [toUserId]);
    if (!u || u.status === 'deleted') throw new HttpError(404, 'Пользователь не найден.');
    const g = await db.get(`SELECT ${GIFT_COLS} FROM gifts_catalog WHERE id = ?`, [giftId]);
    if (!g) throw new HttpError(404, 'Подарок не найден.');
    const s = await settings();
    const msg = cleanMessage(message, s.gift_message_max);
    const ug = await db.tx(async (t) => {
      const now = nowIso();
      const row = await t.get(`INSERT INTO user_gifts (gift_id, owner_id, sender_id, message, source, price_paid, received_at) VALUES (?, ?, NULL, ?, 'admin', 0, ?) RETURNING id`, [g.id, toUserId, msg, now]);
      await t.run(`INSERT INTO gift_transfers (user_gift_id, gift_id, from_id, to_id, kind, message, price, created_at) VALUES (?, ?, NULL, ?, 'admin', ?, 0, ?)`, [row.id, g.id, toUserId, msg, now]);
      return row;
    });
    await audit({ actor: actor.id, event: 'gift_grant', target: toUserId, ip, next: { gift: g.name, userGiftId: ug.id }, reason });
    const payload = { id: ug.id, giftId: g.id, name: g.name, art: g.art, rarity: g.rarity, anim: g.anim, imageUrl: g.image_type ? `/api/gifts/${g.id}/image` : null };
    await sanctions?.notice(toUserId, 'gift', { ...payload, from: null, message: msg, admin: true });
    hub?.emit([toUserId], { t: 'gift', ...payload, from: null, message: msg });
    return ug;
  }

  async function adminRevoke({ actor, userGiftId, reason, ip }) {
    const ug = await db.get('SELECT id, gift_id, owner_id, revoked_at FROM user_gifts WHERE id = ?', [Number(userGiftId)]);
    if (!ug || ug.revoked_at) throw new HttpError(404, 'Подарок не найден или уже изъят.');
    const { changes } = await db.run('UPDATE user_gifts SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [nowIso(), ug.id]);
    if (!changes) throw new HttpError(409, 'Подарок уже изъят.');
    await db.run(`INSERT INTO gift_transfers (user_gift_id, gift_id, from_id, to_id, kind, message, price, created_at) VALUES (?, ?, ?, ?, 'revoke', ?, 0, ?)`, [ug.id, ug.gift_id, ug.owner_id, ug.owner_id, String(reason).slice(0, 140), nowIso()]);
    await audit({ actor: actor.id, event: 'gift_revoke', target: ug.owner_id, ip, next: { userGiftId: ug.id }, reason });
    hub?.emit([ug.owner_id], { t: 'gift-revoked', id: ug.id });
    return ug;
  }

  /** Возврат покупки: GVC возвращаются отправителю один раз, подарок изымается (если ещё не изъят). */
  async function adminRefund({ actor, txUid, reason, ip }) {
    const orig = await db.get('SELECT * FROM economy_transactions WHERE uid = ?', [String(txUid)]);
    if (!orig || orig.kind !== 'purchase') throw new HttpError(404, 'Покупка не найдена.');
    const res = await db.tx(async (t) => {
      const r = await apply(t, { userId: orig.user_id, kind: 'refund', amount: orig.amount, direction: 1, reason, refType: 'tx', refId: orig.uid, idemKey: `refund:${orig.uid}`, actorId: actor.id });
      if (r.duplicate) throw new HttpError(409, 'Эта покупка уже возвращена.');
      if (orig.ref_type === 'user_gift') {
        const now = nowIso();
        const ch = await t.run('UPDATE user_gifts SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [now, Number(orig.ref_id)]);
        if (ch.changes) {
          const ug = await t.get('SELECT gift_id, owner_id FROM user_gifts WHERE id = ?', [Number(orig.ref_id)]);
          await t.run(`INSERT INTO gift_transfers (user_gift_id, gift_id, from_id, to_id, kind, message, price, created_at) VALUES (?, ?, ?, ?, 'revoke', 'refund', 0, ?)`, [Number(orig.ref_id), ug.gift_id, ug.owner_id, ug.owner_id, now]);
        }
      }
      return r.tx;
    });
    await audit({ actor: actor.id, event: 'economy_refund', target: orig.user_id, ip, next: { tx: orig.uid, amount: Number(orig.amount) }, reason });
    await sanctions?.notice(orig.user_id, 'coins', { kind: 'refund', amount: Number(orig.amount), reason });
    hub?.emit([orig.user_id], { t: 'wallet' });
    return res;
  }

  async function seedCatalog() {
    const done = await db.get(`SELECT value FROM economy_settings WHERE key = 'catalog_seeded'`);
    if (done) return;
    const n = await db.get('SELECT COUNT(*) AS n FROM gifts_catalog');
    const now = nowIso();
    if (Number(n.n) === 0) {
      let i = 0;
      for (const g of SEED_GIFTS) {
        await db.run(
          `INSERT INTO gifts_catalog (slug, name, description, rarity, category, price, art, anim, enabled, admin_only, transferable, stock_limit, available_from, available_until, sort, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?, ?)`,
          [g.slug, g.name, g.description, g.rarity, g.category || 'regular', g.price, g.art, g.anim, g.admin_only || 0, g.stock_limit ?? null, g.available_from ?? null, g.available_until ?? null, i++, now, now]
        );
      }
    }
    await db.run(`INSERT INTO economy_settings (key, value, updated_at) VALUES ('catalog_seeded', '1', ?) ON CONFLICT (key) DO NOTHING`, [now]);
  }

  return {
    settings, setSetting, requireEnabled, apply, txShape, balanceOf, ensureWelcome, claimDaily, dailyState, transfer,
    adminAdjust, adminGrant, adminRevoke, adminRefund, giftShape, GIFT_COLS, catalog, collection, sendGift, transferGift, setHidden,
    seedCatalog, ugShape, UG_SELECT, isAvailable,
  };
}
