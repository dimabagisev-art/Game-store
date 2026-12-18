import crypto from 'node:crypto';
import { HttpError, nowIso } from './util.js';

/**
 * GVAM — внутренняя виртуальная единица GameVault для NFT-рынка. НЕ деньги и НЕ криптовалюта: вывода, продажи за реальные деньги, платежей и обещаний дохода нет.
 * Баланс GVAM независим от GVC. Всё считается только на сервере, в транзакции БД, списание атомарно (UPDATE … WHERE balance >= ?), отрицательный баланс невозможен.
 *
 * Курс (GVC за 1 GVAM, хранится как целое ×10000) считается прозрачной моделью спроса/предложения, а не случайно:
 *   давление = (покупки GVAM − продажи GVAM) + 0,5 × поток NFT-сделок;     (накапливается в gvam_market.demand / nft_flow)
 *   изменение за шаг = чувствительность × давление / (ликвидность + |давление|)   — ограничено ±MAX_STEP за шаг;
 *   затем небольшое возвращение к базовому курсу, ограничение мин/макс. Шаг примерно раз в минуту (лениво, без тяжёлых фоновых процессов).
 * Ликвидность = 1000 + GVAM в обращении. Все ручные изменения курса пишутся в журнал.
 */
export const GVAM_DEFAULTS = {
  enabled: 1, exchange_enabled: 1, market_enabled: 1, paused: 0,
  auto_model: 1, base_rate_e4: 100000, min_rate_e4: 10000, max_rate_e4: 10000000,
  sensitivity_bp: 400, fee_exchange_bp: 200, fee_market_bp: 500,
  exchange_daily_max: 5000, exchange_min: 1, tick_sec: 60,
};
const KEY = (k) => 'gvam_' + k;
const MAX_STEP = 0.05;
export const RATE_RANGES = ['1h', '24h', '7d', '30d', 'all'];
const RANGE_MS = { '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };

export function createGvam({ db, hub, audit }) {
  // ---------- настройки ----------
  async function settings() {
    const rows = await db.all(`SELECT key, value FROM economy_settings WHERE key LIKE 'gvam\\_%' ESCAPE '\\'`);
    const out = { ...GVAM_DEFAULTS };
    for (const r of rows) { const k = r.key.slice(5); if (k in GVAM_DEFAULTS) out[k] = Number(r.value); }
    return out;
  }
  async function setSetting(key, value, actor, reason) {
    if (!(key in GVAM_DEFAULTS)) throw new HttpError(400, 'Неизвестная настройка GVAM.');
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000) throw new HttpError(400, 'Недопустимое значение.');
    if (['enabled', 'exchange_enabled', 'market_enabled', 'paused', 'auto_model'].includes(key) && n > 1) throw new HttpError(400, 'Значение должно быть 0 или 1.');
    if (key.startsWith('fee_') && n > 3000) throw new HttpError(400, 'Комиссия не может превышать 30%.');
    if (key === 'sensitivity_bp' && n > 5000) throw new HttpError(400, 'Чувствительность слишком велика.');
    if (['base_rate_e4', 'min_rate_e4', 'max_rate_e4'].includes(key) && n < 100) throw new HttpError(400, 'Курс слишком мал.');
    const cur = await settings();
    const old = cur[key];
    const next = { ...cur, [key]: n };
    if (next.min_rate_e4 > next.max_rate_e4) throw new HttpError(400, 'Минимальный курс больше максимального.');
    const now = nowIso();
    const upd = await db.run('UPDATE economy_settings SET value = ?, updated_at = ? WHERE key = ?', [String(n), now, KEY(key)]);
    if (!upd.changes) await db.run('INSERT INTO economy_settings (key, value, updated_at) VALUES (?, ?, ?)', [KEY(key), String(n), now]);
    await audit({ actor: actor?.id, event: 'gvam.setting', target: key, old: String(old), next: String(n), reason });
    return n;
  }

  // ---------- рынок и курс ----------
  async function market() {
    let m = await db.get('SELECT * FROM gvam_market WHERE id = 1');
    if (!m) {
      const s = await settings();
      await db.run('INSERT INTO gvam_market (id, rate_e4, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING', [s.base_rate_e4, nowIso()]);
      await db.run(`INSERT INTO gvam_rate_history (ts, rate_e4, source) SELECT ?, ?, 'init' WHERE NOT EXISTS (SELECT 1 FROM gvam_rate_history)`, [nowIso(), s.base_rate_e4]);
      m = await db.get('SELECT * FROM gvam_market WHERE id = 1');
    }
    return m;
  }
  async function circulating(q = db) {
    const r = await q.get('SELECT COALESCE(SUM(balance), 0) AS n FROM gvam_wallets');
    return Number(r.n);
  }
  const clampRate = (x, s) => Math.max(s.min_rate_e4, Math.min(s.max_rate_e4, Math.round(x)));

  /** Один шаг модели. Вызывается лениво (при запросе курса) и раз в минуту обслуживанием. force — для тестов. */
  async function tick({ force = false } = {}) {
    const s = await settings();
    const m = await market();
    const last = Date.parse(m.updated_at.endsWith('Z') ? m.updated_at : m.updated_at + 'Z');
    if (!force && Date.now() - last < s.tick_sec * 1000) return m;
    return db.tx(async (t) => {
      const cur = await t.get('SELECT * FROM gvam_market WHERE id = 1');
      let rate = Number(cur.rate_e4);
      if (s.auto_model && !s.paused) {
        const pressure = Number(cur.demand) + 0.5 * Number(cur.nft_flow);
        const liq = 1000 + (await circulating(t));
        const step = Math.max(-MAX_STEP, Math.min(MAX_STEP, (s.sensitivity_bp / 10000) * pressure / (liq + Math.abs(pressure))));
        const revert = (s.base_rate_e4 - rate) * 0.01; // мягкое возвращение к базовому курсу
        rate = clampRate(rate * (1 + step) + revert, s);
      }
      const since = new Date(Date.now() - 3600e3).toISOString();
      const vol = await t.get(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'buy' THEN gvam_amount END), 0) AS b, COALESCE(SUM(CASE WHEN direction = 'sell' THEN gvam_amount END), 0) AS s FROM gvam_exchanges WHERE created_at >= ?`, [since]);
      const nftVol = await t.get(`SELECT COALESCE(SUM(price), 0) AS n FROM nft_listings WHERE status = 'sold' AND closed_at >= ?`, [since]);
      const now = nowIso();
      await t.run('UPDATE gvam_market SET rate_e4 = ?, demand = demand * 0.5, nft_flow = nft_flow * 0.5, updated_at = ? WHERE id = 1', [rate, now]);
      await t.run('INSERT INTO gvam_rate_history (ts, rate_e4, vol_buy, vol_sell, vol_nft, source) VALUES (?, ?, ?, ?, ?, ?)', [now, rate, Number(vol.b), Number(vol.s), Number(nftVol.n), s.auto_model && !s.paused ? 'auto' : 'hold']);
      return t.get('SELECT * FROM gvam_market WHERE id = 1');
    });
  }
  async function currentRate() { const m = await tick(); return Number(m.rate_e4); }

  async function manualRate(actor, rateE4, reason) {
    const s = await settings();
    const n = Math.trunc(Number(rateE4));
    if (!Number.isFinite(n) || n < s.min_rate_e4 || n > s.max_rate_e4) throw new HttpError(400, 'Курс вне допустимого диапазона.');
    if (!reason || String(reason).trim().length < 5) throw new HttpError(400, 'Укажите причину (не короче 5 символов).');
    const m = await market();
    await db.tx(async (t) => {
      await t.run('UPDATE gvam_market SET rate_e4 = ?, demand = 0, nft_flow = 0, updated_at = ? WHERE id = 1', [n, nowIso()]);
      await t.run(`INSERT INTO gvam_rate_history (ts, rate_e4, source) VALUES (?, ?, 'manual')`, [nowIso(), n]);
    });
    await audit({ actor: actor.id, event: 'gvam.rate.manual', old: String(m.rate_e4), next: String(n), reason: String(reason).slice(0, 300) });
    return n;
  }

  async function rateInfo(range = '24h') {
    if (!RATE_RANGES.includes(range)) range = '24h';
    const m = await tick();
    const since = range === 'all' ? '0' : new Date(Date.now() - RANGE_MS[range]).toISOString();
    let pts = await db.all('SELECT ts, rate_e4, vol_buy, vol_sell, vol_nft FROM gvam_rate_history WHERE ts >= ? ORDER BY ts DESC LIMIT 600', [since]);
    pts = pts.reverse();
    if (!pts.length) pts = [{ ts: m.updated_at, rate_e4: m.rate_e4, vol_buy: 0, vol_sell: 0, vol_nft: 0 }];
    const rates = pts.map((p) => Number(p.rate_e4));
    const first = rates[0], cur = Number(m.rate_e4);
    const ex = await db.get('SELECT COALESCE(SUM(gvam_amount), 0) AS v, COUNT(*) AS n, COUNT(DISTINCT user_id) AS u FROM gvam_exchanges WHERE created_at >= ?', [since]);
    const bs = await db.get(`SELECT COALESCE(SUM(CASE WHEN direction = 'buy' THEN 1 ELSE 0 END), 0) AS b, COALESCE(SUM(CASE WHEN direction = 'sell' THEN 1 ELSE 0 END), 0) AS s FROM gvam_exchanges WHERE created_at >= ?`, [since]);
    return {
      range, rate: cur / 1e4, change: (cur - first) / 1e4, changePct: first ? ((cur - first) / first) * 100 : 0,
      max: Math.max(...rates) / 1e4, min: Math.min(...rates) / 1e4, volume: Number(ex.v), trades: Number(ex.n), traders: Number(ex.u),
      buyers: Number(bs.b), sellers: Number(bs.s), circulating: await circulating(), updatedAt: m.updated_at,
      points: pts.map((p) => ({ t: p.ts, r: Number(p.rate_e4) / 1e4, b: Number(p.vol_buy), s: Number(p.vol_sell), n: Number(p.vol_nft) })),
    };
  }

  // ---------- кошелёк GVAM (apply — только внутри db.tx) ----------
  async function ensureWallet(t, userId) {
    await t.run('INSERT INTO gvam_wallets (user_id, balance, updated_at) VALUES (?, 0, ?) ON CONFLICT (user_id) DO NOTHING', [userId, nowIso()]);
  }
  async function apply(t, { userId, kind, amount, direction, reason = null, refType = null, refId = null, idemKey = null, actorId = null }) {
    amount = Number(amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1_000_000_000) throw new HttpError(400, 'Сумма должна быть целым положительным числом.');
    if (idemKey) {
      const dup = await t.get('SELECT * FROM gvam_transactions WHERE user_id = ? AND idem_key = ?', [userId, idemKey]);
      if (dup) return { tx: dup, duplicate: true };
    }
    await ensureWallet(t, userId);
    if (direction < 0) {
      const { changes } = await t.run('UPDATE gvam_wallets SET balance = balance - ?, spent = spent + ?, updated_at = ? WHERE user_id = ? AND balance >= ?', [amount, amount, nowIso(), userId, amount]);
      if (!changes) throw new HttpError(402, 'Недостаточно GVAM.', undefined, 'insufficient_funds');
    } else {
      await t.run('UPDATE gvam_wallets SET balance = balance + ?, earned = earned + ?, updated_at = ? WHERE user_id = ?', [amount, amount, nowIso(), userId]);
    }
    const w = await t.get('SELECT balance FROM gvam_wallets WHERE user_id = ?', [userId]);
    const id = crypto.randomUUID();
    await t.run(
      `INSERT INTO gvam_transactions (id, user_id, kind, direction, amount, balance_after, ref_type, ref_id, actor_id, reason, idem_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, kind, direction < 0 ? -1 : 1, amount, Number(w.balance), refType, refId, actorId, reason ? String(reason).slice(0, 300) : null, idemKey, nowIso()]
    );
    return { tx: await t.get('SELECT * FROM gvam_transactions WHERE id = ?', [id]), duplicate: false };
  }
  async function balanceOf(userId) {
    const w = await db.get('SELECT balance, earned, spent FROM gvam_wallets WHERE user_id = ?', [userId]);
    return { balance: Number(w?.balance || 0), earned: Number(w?.earned || 0), spent: Number(w?.spent || 0), currency: 'GVAM' };
  }
  const txShape = (x) => ({ id: x.id, kind: x.kind, direction: Number(x.direction), amount: Number(x.amount), balanceAfter: Number(x.balance_after), refType: x.ref_type, refId: x.ref_id, reason: x.reason, at: x.created_at });

  async function requireOpen(what = 'market') {
    const s = await settings();
    if (!s.enabled) throw new HttpError(503, 'GVAM временно отключён.');
    if (s.paused) throw new HttpError(503, 'Операции GVAM приостановлены администрацией.');
    if (what === 'exchange' && !s.exchange_enabled) throw new HttpError(503, 'Обмен GVC ↔ GVAM сейчас отключён.');
    if (what === 'market' && !s.market_enabled) throw new HttpError(503, 'Маркетплейс сейчас отключён.');
    return s;
  }

  // ---------- обмен ----------
  /** Котировка: считается только на сервере. dir: 'buy' (GVC → GVAM) | 'sell' (GVAM → GVC). amount — в GVAM. */
  async function quote(dir, amount, s0) {
    const s = s0 || (await requireOpen('exchange'));
    amount = Number(amount);
    if (dir !== 'buy' && dir !== 'sell') throw new HttpError(400, 'Направление обмена указано неверно.');
    if (!Number.isInteger(amount) || amount < s.exchange_min || amount > 1_000_000) throw new HttpError(400, `Количество GVAM: целое от ${s.exchange_min} до 1 000 000.`);
    const rate = await currentRate();
    const gross = dir === 'buy' ? Math.ceil((amount * rate) / 1e4) : Math.floor((amount * rate) / 1e4);
    const fee = Math.ceil((gross * s.fee_exchange_bp) / 10000);
    const total = dir === 'buy' ? gross + fee : Math.max(0, gross - fee);
    return { dir, gvam: amount, rateE4: rate, rate: rate / 1e4, gross, fee, total, feeBp: s.fee_exchange_bp };
  }
  /** Исполнение по свежему курсу; если курс ушёл от котировки больше чем на 1% — просим подтвердить заново. */
  async function executeExchange(userId, { dir, gvam, quotedRateE4, idemKey }, economy) {
    const s = await requireOpen('exchange');
    const q = await quote(dir, gvam, s);
    if (quotedRateE4 && Math.abs(q.rateE4 - quotedRateE4) / quotedRateE4 > 0.01) throw new HttpError(409, 'Курс изменился. Проверьте новые условия и подтвердите заново.', undefined, 'rate_changed', { quote: q });
    if (q.total <= 0) throw new HttpError(400, 'Сумма обмена слишком мала.');
    const day = new Date(Date.now() - 86400e3).toISOString();
    return db.tx(async (t) => {
      const used = await t.get('SELECT COALESCE(SUM(gvam_amount), 0) AS n FROM gvam_exchanges WHERE user_id = ? AND created_at >= ?', [userId, day]);
      if (Number(used.n) + q.gvam > s.exchange_daily_max) throw new HttpError(429, 'Превышен дневной лимит обмена.', undefined, 'daily_limit');
      const id = crypto.randomUUID();
      const ik = idemKey ? 'ex:' + idemKey : null;
      if (dir === 'buy') {
        await economy.apply(t, { userId, kind: 'exchange_buy', amount: q.total, direction: -1, reason: `Обмен на ${q.gvam} GVAM`, refType: 'gvam_exchange', refId: id, idemKey: ik });
        await apply(t, { userId, kind: 'exchange_buy', amount: q.gvam, direction: 1, refType: 'gvam_exchange', refId: id, idemKey: ik });
        await t.run('UPDATE gvam_market SET demand = demand + ?, gvc_reserve = gvc_reserve + ?, fees_gvc = fees_gvc + ?, updated_at = updated_at WHERE id = 1', [q.gvam, q.gross, q.fee]);
      } else {
        await apply(t, { userId, kind: 'exchange_sell', amount: q.gvam, direction: -1, refType: 'gvam_exchange', refId: id, idemKey: ik });
        await economy.apply(t, { userId, kind: 'exchange_sell', amount: q.total, direction: 1, reason: `Обмен ${q.gvam} GVAM`, refType: 'gvam_exchange', refId: id, idemKey: ik });
        await t.run('UPDATE gvam_market SET demand = demand - ?, gvc_reserve = gvc_reserve - ?, fees_gvc = fees_gvc + ?, burned_gvam = burned_gvam + ? WHERE id = 1', [q.gvam, q.gross, q.fee, q.gvam]);
      }
      await t.run('INSERT INTO gvam_exchanges (id, user_id, direction, gvam_amount, gvc_gross, fee_gvc, gvc_net, rate_e4, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, userId, dir, q.gvam, q.gross, q.fee, q.total, q.rateE4, nowIso()]);
      return { id, ...q };
    });
  }
  async function exchangeHistory(userId, limit = 30) {
    const rows = await db.all('SELECT * FROM gvam_exchanges WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', [userId, limit]);
    return rows.map((x) => ({ id: x.id, dir: x.direction, gvam: Number(x.gvam_amount), gross: Number(x.gvc_gross), fee: Number(x.fee_gvc), total: Number(x.gvc_net), rate: Number(x.rate_e4) / 1e4, at: x.created_at }));
  }

  // ---------- админ ----------
  async function adminAdjust(actor, userId, type, amount, reason) {
    if (!reason || String(reason).trim().length < 5) throw new HttpError(400, 'Укажите причину (не короче 5 символов).');
    const u = await db.get('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', [userId]);
    if (!u) throw new HttpError(404, 'Пользователь не найден.');
    const out = await db.tx((t) => apply(t, { userId, kind: type === 'credit' ? 'admin_credit' : 'admin_debit', amount, direction: type === 'credit' ? 1 : -1, reason, actorId: actor.id }));
    await audit({ actor: actor.id, event: 'gvam.adjust.' + type, target: userId, meta: { amount: Number(amount) }, reason: String(reason).slice(0, 300) });
    hub.emit([userId], { t: 'wallet' });
    return out.tx;
  }
  async function adminStats() {
    const m = await market();
    const d = new Date(Date.now() - 86400e3).toISOString();
    const [ex, nft, holders, susp] = await Promise.all([
      db.get('SELECT COUNT(*) AS n, COALESCE(SUM(gvam_amount), 0) AS v FROM gvam_exchanges WHERE created_at >= ?', [d]),
      db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(price), 0) AS v FROM nft_listings WHERE status = 'sold' AND closed_at >= ?`, [d]),
      db.get('SELECT COUNT(*) AS n FROM gvam_wallets WHERE balance > 0'),
      db.get(`SELECT COUNT(*) AS n FROM gvam_transactions WHERE created_at >= ? AND amount >= 1000`, [d]),
    ]);
    return { rate: Number(m.rate_e4) / 1e4, reserveGvc: Number(m.gvc_reserve), feesGvc: Number(m.fees_gvc), feesGvam: Number(m.fees_gvam), burnedGvam: Number(m.burned_gvam), circulating: await circulating(), holders: Number(holders.n), exchanges24h: Number(ex.n), exchangeVolume24h: Number(ex.v), nftSales24h: Number(nft.n), nftVolume24h: Number(nft.v), largeOps24h: Number(susp.n) };
  }

  return { settings, setSetting, market, tick, currentRate, manualRate, rateInfo, apply, balanceOf, txShape, ensureWallet, requireOpen, quote, executeExchange, exchangeHistory, adminAdjust, adminStats, circulating };
}
