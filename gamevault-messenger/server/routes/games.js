import { Router } from 'express';
import { ah, HttpError, bad, nowIso } from '../util.js';
import { requireAuth } from '../auth.js';
import { limiter } from '../security.js';
import { scrub } from '../eventlog.js';
import { school, practice, sprint } from '../chess-school.js';
import { review } from '../chess-review.js';
import { attention,focusReport,paceHistory } from '../chess-league.js';
import { getHint, gameAction, startGame, readGame, lobby, reportPlayer, endRestrictedGame, notifyPlayers } from '../games.js';

const perMinute = limit => limiter({ windowMs: 60_000, limit }, undefined, { perUser: true });

export function gameRoutes(ctx) {
  const r = Router();
  r.use(requireAuth);
  r.get('/', ah(async (req, res) => res.json(await lobby(ctx, req.user.id))));
  r.post('/start', perMinute(15), ah(async (req, res) => res.json(await startGame(ctx, req.user, req.body || {}))));
  r.get('/school/sprint',perMinute(12),(req,res)=>res.json(sprint));
  r.get('/school', ah(async (req,res)=>res.json(await school(ctx.db,req.user.id))));
  r.post('/school/:id',perMinute(100),ah(async (req,res)=>res.json(await practice(ctx.db,req.user.id,req.params.id,req.body||{}))));
  r.post('/:id/analysis',perMinute(8),ah(async (req,res)=>res.json(await review(ctx.db,req.user.id,req.params.id))));
  r.get('/:id', ah(async (req, res) => res.json(await readGame(ctx, req.user.id, req.params.id))));
  r.post('/:id/attention',perMinute(70),ah(async (req,res)=>res.json(await attention(ctx.db,req.user.id,req.params.id,req.body||{}))));
  r.post('/:id/report', perMinute(6), ah(async (req, res) => {
    await reportPlayer(ctx.db, req.user.id, req.params.id, req.body?.reason);
    res.json({ ok: true });
  }));
  r.post('/:id/hint', perMinute(24), ah(async (req,res) => {
    res.json(await getHint(ctx, req.user.id, req.params.id, req.body?.version));
  }));
  r.post('/:id/:action', perMinute(90), ah(async (req, res) => {
    res.json(await gameAction(ctx, req.user.id, req.params.id, req.params.action, req.body || {}));
  }));
  return r;
}

const caseQuery = `SELECT c.*, g.white_id, g.black_id, w.username AS white_name, b.username AS black_name,
  g.result, g.state, g.reason, u.username, u.role, a.username AS reviewer
  FROM chess_cases c JOIN chess_games g ON c.game_id=g.id JOIN users u ON c.player_id=u.id
  JOIN users w ON g.white_id=w.id JOIN users b ON g.black_id=b.id LEFT JOIN users a ON a.id=c.reviewer_id`;
function caseId(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw bad('Некорректный номер обращения.');
  return id;
}
export function gameAdminRoutes(ctx) {
  const { rbac, db, hub, audit, verify } = ctx;
  const r = Router();
  r.use(requireAuth, rbac.require('games.view'));
  r.get('/', ah(async (req, res) => {
    const filter = req.query.closed === '1' ? "c.status <> 'open'" : "c.status = 'open'";
    const cursor = Number(req.query.before);
    const before = Number.isInteger(cursor) && cursor > 0 && cursor <= 2147483647 ? cursor : 2147483647;
    const items = await db.all(caseQuery + ` WHERE ${filter} AND c.id < ? ORDER BY c.id DESC LIMIT 31`, [before]);
    const counts = await db.get(`SELECT
      (SELECT COUNT(*) FROM chess_cases WHERE status='open') AS pending,
      (SELECT COUNT(*) FROM chess_games WHERE state='active' AND deadline>?) AS active,
      (SELECT COUNT(*) FROM chess_cases WHERE status='limited' AND restricted_until>?) AS limited`, [nowIso(), nowIso()]);
    res.json({ items: items.slice(0,30), next: items.length > 30 ? items[29].id : null, counts });
  }));
  r.get('/:id', ah(async (req, res) => {
    const item = await db.get(caseQuery + ' WHERE c.id=?', [caseId(req)]);
    if (!item) throw new HttpError(404, 'Обращение не найдено.');
    const g = await db.get('SELECT id, moves, white_invalid, black_invalid, rated, pace, white_id, updated_at FROM chess_games WHERE id=?', [item.game_id]);
    if (!g) throw new HttpError(404, 'Партия не найдена.');
    const invalid = item.white_id === item.player_id ? g.white_invalid : g.black_invalid;
    const moves=JSON.parse(g.moves);
    const activity=await focusReport(db,item.game_id,item.player_id,item.player_id===item.white_id,moves.length);
    const pace=await paceHistory(db,item.player_id,g);
    res.json({ item, invalid, moves, activity, pace });
  }));
  r.post('/:id/decision', rbac.require('games.moderate'), perMinute(15), ah(async (req, res) => {
    const item = await db.get(caseQuery + ' WHERE c.id=?', [caseId(req)]);
    if (!item) throw new HttpError(404, 'Обращение не найдено.');
    if ([item.white_id, item.black_id].includes(req.user.id)) throw new HttpError(403, 'Нельзя рассматривать собственную партию.');
    const decision = req.body?.decision;
    if (!(item.status === 'open' && ['dismissed', 'limited'].includes(decision))
        && !(item.status === 'limited' && decision === 'revoked')) throw new HttpError(409, 'Решение уже принято.');
    rbac.assertCanActOn(req.user, { id: item.player_id, role: item.role });
    await verify.assertTouchable(req.user, item.player_id);
    const reason = req.body?.reason;
    if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 300) throw bad('Укажите причину.');
    await ctx.reauth(req, 'game_review');
    const until = decision === 'limited' ? new Date(Date.now() + 86400_000).toISOString() : null;
    const note = scrub(reason.trim());
    const ended = await db.tx(async tx => {
      const { changes } = await tx.run(`UPDATE chess_cases SET status=?, reviewer_id=?, reviewed_at=?, note=?, restricted_until=?
        WHERE id=? AND status=?`, [decision, req.user.id, nowIso(), note, until, item.id, item.status]);
      if (!changes) throw new HttpError(409, 'Решение уже принято.');
      return until ? endRestrictedGame(tx, item.player_id) : null;
    });
    await audit({ actor: req.user.id, event: 'admin_game_review', target: item.player_id, ip: req.ip,
      old: item.status, next: decision, meta: { caseId: item.id, until }, reason: note });
    for(const game of ended || []) notifyPlayers(hub,game);
    res.json({ ok: true, until });
  }));
  return r;
}
