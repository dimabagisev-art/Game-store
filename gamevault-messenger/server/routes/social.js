import { Router } from 'express';
import pkg from '../../package.json' with { type: 'json' };
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { limiter, createLockout } from '../security.js';
import { requireAuth } from '../auth.js';
import { VKINDS } from '../verify.js';
import { parseCover } from '../users.js';

export const BOT_NAME = 'Verification';
const BASE32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newKey = () => { const b = crypto.randomBytes(16); let s = ''; for (const x of b) s += BASE32[x % 32]; return `GV-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}`; };
const normKey = (k) => String(k ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashKey = (k) => crypto.createHash('sha256').update('gv-recovery:' + normKey(k)).digest('hex');
const eqHex = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const intp = (x, l = 'Параметр') => { const n = Number(x); if (!Number.isInteger(n) || n <= 0) throw bad(`${l} указан неверно.`); return n; };

/** Публичное восстановление доступа по ключу восстановления (почта не используется). Подключается ДО authRoutes. */
export function recoveryPublicRoutes(ctx) {
  const { db, cfg, audit, hub } = ctx;
  const r = Router();
  const lim = limiter({ windowMs: 15 * 60_000, limit: 20 }, 'Слишком много попыток восстановления. Подождите.');
  r.post('/recover', lim, ah(async (req, res) => {
    const name = String(req.body?.username ?? '').trim().toLowerCase().replace(/^@/, '');
    const u = await db.get(`SELECT u.id, u.email, u.username, k.key_hash, k.failed_count, k.locked_until FROM users u LEFT JOIN account_recovery_keys k ON k.user_id = u.id WHERE (u.username_lc = ? OR u.email = ?) AND u.status IN ('active','pending')`, [name, name]);
    const fail = () => new HttpError(400, 'Имя пользователя или ключ восстановления неверны.');
    if (!u || !u.key_hash) { await new Promise((r2) => setTimeout(r2, 200)); throw fail(); }
    if (u.locked_until && Date.parse(u.locked_until) > Date.now()) throw new HttpError(429, 'Слишком много неверных ключей. Повторите позже или обратитесь в поддержку.');
    if (!eqHex(hashKey(req.body?.key), u.key_hash)) {
      const f = Number(u.failed_count) + 1;
      await db.run('UPDATE account_recovery_keys SET failed_count = ?, locked_until = ? WHERE user_id = ?', [f, f >= 5 ? new Date(Date.now() + 3600_000).toISOString() : null, u.id]);
      await audit({ actor: null, event: 'recovery.fail', target: u.id, ip: req.ip });
      throw fail();
    }
    const pass = v.password(req.body?.password, { email: u.email || '', username: u.username });
    const hash = await bcrypt.hash(pass, cfg.bcryptCost);
    await db.tx(async (t) => {
      await t.run(`UPDATE users SET password_hash = ?, status = CASE WHEN status = 'pending' THEN 'active' ELSE status END WHERE id = ?`, [hash, u.id]);
      await t.run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
      await t.run('UPDATE account_recovery_keys SET last_used_at = ?, failed_count = 0, locked_until = NULL WHERE user_id = ?', [nowIso(), u.id]);
    });
    hub?.disconnectUser(u.id);
    await audit({ actor: u.id, event: 'recovery.done', target: u.id, ip: req.ip });
    res.json({ ok: true, note: 'Пароль изменён, все сеансы завершены. Ключ остаётся действующим — при желании создайте новый в настройках.' });
  }));
  return r;
}

/** Всё, что требует входа: ключ восстановления, юзернеймы, верификация и бот, поддержка, фон профиля. */
export function socialRoutes(ctx) {
  const { db, cfg, audit, hub, verify, usernames, support, rbac } = ctx;
  const r = Router();
  r.use(requireAuth);
  const lim = limiter({ windowMs: 60_000, limit: 30 }, undefined, { perUser: true });
  const strict = limiter({ windowMs: 60_000, limit: 8 }, 'Слишком часто. Подождите минуту.', { perUser: true });

  // ----- ключ восстановления -----
  r.get('/account/recovery-key', ah(async (req, res) => {
    const k = await db.get('SELECT created_at, last_used_at FROM account_recovery_keys WHERE user_id = ?', [req.user.id]);
    res.json({ set: !!k, createdAt: k?.created_at || null, lastUsedAt: k?.last_used_at || null });
  }));
  r.post('/account/recovery-key', strict, ah(async (req, res) => {
    const row = await db.get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    if (!req.body?.password || !(await bcrypt.compare(String(req.body.password), row.password_hash))) throw new HttpError(403, 'Неверный пароль.', 'password');
    const key = newKey();
    await db.run('DELETE FROM account_recovery_keys WHERE user_id = ?', [req.user.id]);
    await db.run('INSERT INTO account_recovery_keys (user_id, key_hash, created_at) VALUES (?, ?, ?)', [req.user.id, hashKey(key), nowIso()]);
    await audit({ actor: req.user.id, event: 'recovery.key.create', target: req.user.id, ip: req.ip });
    res.status(201).json({ key, note: 'Сохраните ключ в надёжном месте. Он показывается один раз; сервер хранит только его хеш.' });
  }));

  // ----- юзернеймы -----
  r.get('/username/check', lim, ah(async (req, res) => res.json(await usernames.check(req.user.id, String(req.query.name ?? '')))));
  r.get('/username/mine', ah(async (req, res) => res.json(await usernames.mine(req.user.id))));
  r.post('/username/change', strict, ah(async (req, res) => res.json(await usernames.change(req.user.id, req.body?.username))));
  r.get('/username/market', lim, ah(async (req, res) => res.json({ items: await usernames.browse({ q: req.query.q, sort: req.query.sort }) })));
  r.post('/username/cancel', lim, ah(async (req, res) => { await usernames.cancel(req.user.id, req.body?.listingId); res.json({ ok: true }); }));

  // ----- фон профиля / имени (подарок или NFT) -----
  r.put('/me/cover', lim, ah(async (req, res) => {
    const b = req.body || {};
    let cover = null;
    if (b.kind && b.kind !== 'none') {
      const kind = v.oneOf(b.kind, 'Тип', ['nft', 'gift', 'color'], { field: 'kind' });
      const target = v.oneOf(b.target ?? 'profile', 'Область', ['profile', 'name'], { field: 'target' });
      cover = { kind, target, pattern: !!b.pattern };
      if (kind === 'nft') {
        const it = await db.get('SELECT i.id, i.number, i.rarity, i.attrs, c.name AS cname, c.image_id FROM nft_items i JOIN nft_collections c ON c.id = i.collection_id WHERE i.id = ? AND i.owner_id = ?', [String(b.ref), req.user.id]);
        if (!it) throw new HttpError(403, 'Этот NFT вам не принадлежит.');
        const at = JSON.parse(it.attrs);
        Object.assign(cover, { ref: it.id, bg: at.bg, symbol: at.symbol, hue: at.hue, rarity: it.rarity, name: `${it.cname} #${it.number}`, imageId: it.image_id || null, model: at.model });
      } else if (kind === 'gift') {
        const g = await db.get('SELECT ug.id, g.art, g.rarity, g.name FROM user_gifts ug JOIN gifts_catalog g ON g.id = ug.gift_id WHERE ug.id = ? AND ug.owner_id = ? AND ug.revoked_at IS NULL', [intp(b.ref), req.user.id]);
        if (!g) throw new HttpError(403, 'Этого подарка у вас нет.');
        cover.ref = Number(g.id); cover.art = g.art; cover.name = g.name; cover.rarity = g.rarity;
      } else {
        if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color ?? ''))) throw bad('Цвет указан неверно.');
        cover.color = b.color; cover.color2 = /^#[0-9a-fA-F]{6}$/.test(String(b.color2 ?? '')) ? b.color2 : b.color;
      }
    }
    // сохраняем отдельно профиль и имя
    const cur = parseCover(req.user.cover_json || (await db.get('SELECT cover_json FROM users WHERE id = ?', [req.user.id]))?.cover_json) || {};
    const tgt = cover ? cover.target : v.oneOf(b.target ?? 'profile', 'Область', ['profile', 'name'], { field: 'target' });
    const next = { ...(cur.profile || cur.name ? cur : {}) };
    if (cover) next[tgt] = cover; else delete next[tgt];
    await db.run('UPDATE users SET cover_json = ? WHERE id = ?', [Object.keys(next).length ? JSON.stringify(next) : null, req.user.id]);
    hub.emit([req.user.id], { t: 'refresh_me' });
    res.json({ cover: Object.keys(next).length ? next : null });
  }));

  // ----- верификация -----
  r.get('/verify/me', ah(async (req, res) => res.json(await verify.mine(req.user.id))));
  r.get('/verify/info', ah(async (req, res) => {
    const s = await verify.settings();
    res.json({ kinds: VKINDS, privileges: { trust: !!s.trust_label, searchBoost: !!s.search_boost, spamImmunity: !!s.spam_immunity } });
  }));
  r.get('/bots/search', limiter({ windowMs: 60_000, limit: 20 }), ah(async (req, res) => {
    // бот находится ТОЛЬКО по точному запросу @Verification — в обычных списках и поиске людей его нет
    const q = String(req.query.q ?? '').trim().toLowerCase();
    res.json({ items: q === '@verification' ? [{ id: 'verification', name: `@${BOT_NAME}`, title: 'GVVOF Verification', about: 'Заявки на верификацию аккаунтов GameVault и жалобы на верифицированные аккаунты.' }] : [] });
  }));
  const mkBtn = (id, label, extra = {}) => ({ id, label, ...extra });
  const MENU = [mkBtn('apply', 'Подать заявку на верификацию'), mkBtn('complain', 'Пожаловаться на человека с верификацией'), mkBtn('remove', 'Убрать верификацию из своего аккаунта навсегда'), mkBtn('status', 'Моя верификация и привилегии')];
  r.post('/bot/verification', limiter({ windowMs: 60_000, limit: 25 }), ah(async (req, res) => {
    const b = req.body || {}; const a = String(b.action || 'start');
    const uid = req.user.id;
    const back = [mkBtn('start', '← В меню')];
    if (a === 'start') return res.json({ text: 'Здравствуйте! Я бот верификации GVVOF. Выберите действие:', buttons: MENU });
    if (a === 'apply') return res.json({ text: 'Расскажите о себе: кто вы и чем известны (от 20 до 600 символов). Заявку рассмотрит владелец проекта.', input: { name: 'body', submit: 'apply_submit', min: 20, max: 600, label: 'Отправить заявку' }, buttons: back });
    if (a === 'apply_submit') { await verify.apply(uid, b.body); return res.json({ text: 'Заявка отправлена. Ответ придёт в этот чат; статус можно посмотреть в пункте «Моя верификация».', buttons: back }); }
    if (a === 'complain') return res.json({ text: 'Укажите имя пользователя с верификацией и опишите проблему. Жалоба уходит по закрытой схеме: на аккаунты «от разработчика» и «по заявке» — только владельцу, на «от команды» — только администрации.', input: { name: 'text', extra: { name: 'username', placeholder: '@username' }, submit: 'complain_submit', min: 10, max: 1000, label: 'Отправить жалобу' }, buttons: back });
    if (a === 'complain_submit') { await verify.complain(uid, b.username, b.text); return res.json({ text: 'Жалоба принята и передана ответственным лицам. Спасибо!', buttons: back }); }
    if (a === 'remove') {
      const k = await verify.kindOf(uid);
      if (!k) return res.json({ text: 'На вашем аккаунте нет верификации.', buttons: back });
      return res.json({ text: 'Убрать верификацию навсегда? Знак исчезнет, а вернуть его сможет только владелец. Это действие необратимо.', buttons: [mkBtn('remove_confirm', 'Подтвердить', { danger: true }), mkBtn('start', 'Отклонить')] });
    }
    if (a === 'remove_confirm') { await verify.removeOwn(uid); return res.json({ text: 'Верификация снята с вашего аккаунта.', buttons: back }); }
    if (a === 'status') {
      const m = await verify.mine(uid);
      const names = { developer: 'от разработчика', team: 'от команды администрации', community: 'по заявке' };
      const lines = [m.verified ? `Ваш аккаунт верифицирован (${names[m.verified]}).` : 'Ваш аккаунт не верифицирован.'];
      if (m.pending) lines.push('Заявка на рассмотрении.');
      else if (m.last) lines.push(`Последняя заявка: ${m.last.status === 'approved' ? 'одобрена' : 'отклонена'}${m.last.note ? ` — ${m.last.note}` : ''}.`);
      lines.push('Привилегии верификации (включаются владельцем):');
      lines.push(`• доверие: знак и подпись в профиле — ${m.settings.trust_label ? 'включено' : 'выключено'}`);
      lines.push(`• приоритет в поиске пользователей — ${m.settings.search_boost ? 'включено' : 'выключено'}`);
      lines.push(`• защита от автоматической спам-блокировки — ${m.settings.spam_immunity ? 'включено' : 'выключено'}`);
      lines.push('• закрытая схема жалоб: их видит только владелец или администрация (зависит от вида)');
      return res.json({ text: lines.join('\n'), buttons: back });
    }
    throw bad('Неизвестное действие бота.');
  }));

  // ----- поддержка -----
  r.get('/support/threads', ah(async (req, res) => res.json({ items: await support.mineList(req.user.id) })));
  r.post('/support/threads', strict, ah(async (req, res) => res.status(201).json({ id: await support.open(req.user.id, req.body?.subject, req.body?.body) })));
  r.get('/support/threads/:id', ah(async (req, res) => res.json(await support.view(req.user.id, req.params.id))));
  r.post('/support/threads/:id/messages', lim, ah(async (req, res) => { await support.userReply(req.user.id, req.params.id, req.body?.body); res.status(201).json({ ok: true }); }));
  r.post('/support/threads/:id/close', lim, ah(async (req, res) => { await support.userClose(req.user.id, req.params.id); res.json({ ok: true }); }));
  return r;
}

/** Часть для сотрудников: верификации, заявки, настройки привилегий, чат поддержки, сводка владельца. */
export function socialAdminRoutes(ctx) {
  const { db, cfg, audit, verify, support, rbac, hub } = ctx;
  const r = Router();
  r.use(requireAuth);
  const need = rbac.require;
  const reasonOf = (b) => v.text(b?.reason ?? '', 'Причина', { min: 3, max: 300, field: 'reason' });

  r.get('/verify', need('users.view'), ah(async (req, res) => res.json({ items: await verify.list(), settings: await verify.settings(), canGrant: { developer: await verify.canGrant(req.user, 'developer'), team: await verify.canGrant(req.user, 'team'), community: await verify.canGrant(req.user, 'community') }, canReview: await rbac.can(req.user.role, 'verify.review') })));
  r.post('/verify/grant', need('users.view'), ah(async (req, res) => {
    const kind = v.oneOf(req.body?.kind, 'Вид', VKINDS, { field: 'kind' });
    res.status(201).json(await verify.grant(req.user, intp(req.body?.userId, 'Пользователь'), kind, req.body?.note));
  }));
  r.post('/verify/revoke', need('users.view'), ah(async (req, res) => { await verify.revoke(req.user, intp(req.body?.userId, 'Пользователь'), reasonOf(req.body)); res.json({ ok: true }); }));
  r.put('/verify/settings', need('settings.manage'), ah(async (req, res) => res.json({ value: await verify.setSetting(req.user, String(req.body?.key), !!req.body?.value) })));
  r.get('/verify/requests', need('verify.review'), ah(async (req, res) => res.json({ items: await verify.requests(String(req.query.status || 'pending')) })));
  r.post('/verify/requests/:id', need('verify.review'), ah(async (req, res) => { await verify.decide(req.user, intp(req.params.id), !!req.body?.approve, req.body?.note); res.json({ ok: true }); }));

  // чат поддержки (сотрудники)
  const sneed = need('support.reply');
  r.get('/support/threads', sneed, ah(async (req, res) => res.json({ items: await support.staffList(req.query.status === 'closed' ? 'closed' : 'open', req.query.mine === '1' ? req.user.id : null) })));
  r.get('/support/threads/:id', sneed, ah(async (req, res) => res.json(await support.staffView(req.params.id))));
  r.post('/support/threads/:id/messages', sneed, ah(async (req, res) => { await support.staffReply(req.user, req.params.id, req.body?.body, { note: !!req.body?.note }); res.status(201).json({ ok: true }); }));
  r.post('/support/threads/:id/close', sneed, ah(async (req, res) => { await support.staffClose(req.user, req.params.id); res.json({ ok: true }); }));
  r.post('/support/threads/:id/assign', sneed, ah(async (req, res) => { await support.staffAssign(req.user, req.params.id, req.body?.userId == null ? null : intp(req.body.userId)); res.json({ ok: true }); }));

  // панель владельца
  r.get('/owner/overview', ah(async (req, res) => {
    if (req.user.role !== 'owner') throw new HttpError(403, 'Только для владельца.');
    const c = async (sql, p = []) => Number((await db.get(sql, p)).n);
    res.json({
      deletedBans:await db.all(`SELECT s.id,COUNT(r.tag) AS browsers,MAX(r.until_at) AS until_at
        FROM sanctions s JOIN users u ON u.id=s.user_id JOIN access_rules r ON s.id=r.sanction_id
        WHERE u.status='deleted' AND s.kind='ban' AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at>?)
        AND r.kind='device' AND r.until_at>? GROUP BY s.id ORDER BY s.id DESC`,[nowIso(),nowIso()]),
      safety: await db.get(`SELECT
        (SELECT COUNT(DISTINCT user_id) FROM sanctions WHERE kind='ban' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)) AS bans,
        (SELECT COUNT(DISTINCT user_id) FROM sanctions WHERE kind='spam' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)) AS spam,
        (SELECT COUNT(*) FROM reports WHERE category='appeal' AND status IN ('new','reviewing')) AS appeals,
        (SELECT COUNT(DISTINCT r.sanction_id) FROM access_rules r JOIN sanctions s ON s.id=r.sanction_id WHERE s.revoked_at IS NULL AND r.until_at>?) AS linked`,Array(3).fill(nowIso())),
      phoneRequired: !!cfg.phoneRequired,
      version: pkg.version, uptimeSec: Math.round(process.uptime()), node: process.version, db: cfg.databaseUrl ? 'postgres' : 'sqlite',
      counts: { users: await c(`SELECT COUNT(*) AS n FROM users WHERE status != 'deleted'`), staff: await c(`SELECT COUNT(*) AS n FROM users WHERE role != 'user'`), verified: await c('SELECT COUNT(*) AS n FROM verifications'), nft: await c('SELECT COUNT(*) AS n FROM nft_items'), openSupport: await c(`SELECT COUNT(*) AS n FROM support_threads WHERE status = 'open'`), pendingVerify: await c(`SELECT COUNT(*) AS n FROM verification_requests WHERE status = 'pending'`), ownerReports: await c(`SELECT COUNT(*) AS n FROM reports WHERE route = 'owner' AND status IN ('new','reviewing')`) },
      imagegen: { configured: !!(process.env.IMAGEGEN_PROVIDER && process.env.IMAGEGEN_PROVIDER !== 'none' && process.env.IMAGEGEN_KEY) },
    });
  }));
  return r;
}
