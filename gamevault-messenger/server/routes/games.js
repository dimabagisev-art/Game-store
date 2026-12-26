import { Router } from 'express';
import { ah, HttpError, bad, nowIso } from '../util.js';
import { requireAuth } from '../auth.js';
import { limiter } from '../security.js';
import { scrub } from '../eventlog.js';
import { school, practice, sprint } from '../chess-school.js';
import { review } from '../chess-review.js';
import { checkStatus,myGameChecks } from '../chess-checks.js';
import { attention,focusReport,paceHistory } from '../chess-league.js';
import { getHint, gameAction, startGame, readGame, lobby, reportPlayer, endRestrictedGame, notifyPlayers } from '../games.js';

const perMinute = limit => limiter({ windowMs: 60_000, limit }, undefined, { perUser: true });

export function gameRoutes(ctx) {
  const r = Router();
  r.use(requireAuth);
  r.get('/', ah(async (req, res) => res.json(await lobby(ctx, req.user.id))));
  r.post('/region',perMinute(8),ah(async(req,res)=>{
    const value=req.body?.region;
    if(value!==null && (typeof value!=='string'||!/^[A-Z]{2}$/.test(value))) throw bad('Проверьте регион.');
    await ctx.db.run('UPDATE users SET chess_region=? WHERE id=?',[value,req.user.id]);
    res.json({region:value});
  }));
  r.post('/start', perMinute(15), ah(async (req, res) => res.json(await startGame(ctx, req.user, req.body || {}))));
  r.get('/school/sprint',perMinute(12),(req,res)=>res.json(sprint));
  r.get('/school', ah(async (req,res)=>res.json(await school(ctx.db,req.user.id))));
  r.post('/school/:id',perMinute(100),ah(async (req,res)=>res.json(await practice(ctx.db,req.user.id,req.params.id,req.body||{}))));
  r.post('/:id/analysis',perMinute(8),ah(async (req,res)=>res.json(await review(ctx.db,req.user.id,req.params.id))));
  r.get('/:id/check',perMinute(60),ah(async(req,res)=>{
    res.json({status:await checkStatus(ctx.db,req.user.id,req.params.id)});
  }));
  r.get('/:id', ah(async (req, res) => res.json(await readGame(ctx, req.user.id, req.params.id))));
  r.post('/:id/attention',perMinute(70),ah(async (req,res)=>res.json(await attention(ctx.db,req.user.id,req.params.id,req.body||{}))));
  r.post('/:id/report', perMinute(6), ah(async (req, res) => {
    await reportPlayer(ctx.db, req.user.id, req.params.id, req.body?.reason);
    ctx.fair.kick();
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

const caseQuery = `SELECT c.*, f.priority,f.watched,f.id AS report_id, g.white_id, g.black_id, w.username AS white_name, b.username AS black_name,
  g.result, g.state, g.reason, u.username, u.role, a.username AS reviewer
  FROM chess_cases c JOIN chess_games g ON c.game_id=g.id JOIN users u ON c.player_id=u.id
  JOIN users w ON g.white_id=w.id JOIN users b ON g.black_id=b.id LEFT JOIN users a ON a.id=c.reviewer_id
  LEFT JOIN chess_fair_reports f ON f.game_id=c.game_id AND f.player_id=c.player_id`;
function caseId(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw bad('Некорректный номер обращения.');
  return id;
}
const reportQuery=`SELECT f.id AS report_id,f.priority,f.watched,f.checked_at,f.finished,
  f.game_id,f.player_id,c.id,c.signal,c.report,c.status,c.restricted_until,c.note,a.username AS reviewer,
  g.white_id,g.black_id,g.result,g.state,g.reason,w.username AS white_name,b.username AS black_name,u.username,u.role
  FROM chess_fair_reports f JOIN chess_games g ON f.game_id=g.id JOIN users u ON u.id=f.player_id
  JOIN users w ON g.white_id=w.id JOIN users b ON g.black_id=b.id
  LEFT JOIN chess_cases c ON c.game_id=f.game_id AND c.player_id=f.player_id LEFT JOIN users a ON a.id=c.reviewer_id`;
const unrelated='g.white_id<>? AND g.black_id<>?';
export function gameAdminRoutes(ctx) {
  const { rbac, db, hub, audit, verify } = ctx;
  const r = Router();
  r.use(requireAuth, rbac.require('games.view'));
  r.get('/', ah(async (req, res) => {
    const scope=req.query.scope, reports=['reports','watch'].includes(scope);
    const filter=reports ? (scope==='watch'?"g.state='active' AND f.finished=0 AND f.watched=1":'1=1')
      : req.query.closed==='1'?"c.status <> 'open'":"c.status = 'open'";
    // Open cases are triaged by score. Include the score and id in the
    // cursor so equal scores paginate correctly, including unscored cases.
    const triage=!reports && req.query.closed!=='1';
    const [cursor,score]=String(req.query.before??'').split('_').map(Number);
    const before=Number.isInteger(cursor)&&cursor>0&&cursor<=2147483647?cursor:2147483647;
    const weight=Number.isInteger(score)&&score>=-1&&score<=100?score:101;
    const q=String(req.query.q||'').trim().replace(/^@/,'').slice(0,40).toLowerCase();
    const key=reports?'f.id':'c.id', uid=req.user.id;
    const rank='COALESCE(f.priority,-1)';
    const offset=triage?`(${rank}<? OR (${rank}=? AND ${key}<?))`:key+'<?';
    const items=await db.all((reports?reportQuery:caseQuery)+
      ` WHERE ${unrelated} AND ${filter} AND ${offset} ${q?'AND LOWER(u.username)=?':''}
        ORDER BY ${triage?rank+' DESC, ':''}${key} DESC LIMIT 31`,
      [uid,uid,...(triage?[weight,weight]:[]),before,...(q?[q]:[])]);
    const counts=await db.get(`SELECT
      (SELECT COUNT(*) FROM chess_cases c JOIN chess_games g ON g.id=c.game_id WHERE c.status='open' AND ${unrelated}) AS pending,
      (SELECT COUNT(*) FROM chess_games WHERE state='active' AND deadline>?) AS active,
      (SELECT COUNT(*) FROM chess_cases WHERE status='limited' AND restricted_until>?) AS limited,
      (SELECT COUNT(*) FROM chess_fair_reports f JOIN chess_games g ON g.id=f.game_id
        WHERE f.watched=1 AND f.finished=0 AND g.state='active' AND ${unrelated}) AS watching,
      (SELECT COUNT(*) FROM chess_fair_jobs WHERE requested>completed) AS queued`,[uid,uid,nowIso(),nowIso(),uid,uid]);
    const last=items[29];
    const next=items.length<=30?null:reports?last.report_id:triage?last.id+'_'+(last.priority??-1):last.id;
    res.json({items:items.slice(0,30),next,counts});
  }));
  const detail=byReport=>ah(async(req,res)=>{
    const item=await db.get((byReport?reportQuery+' WHERE f.id=?':caseQuery+' WHERE c.id=?')+
      ' AND '+unrelated,[caseId(req),req.user.id,req.user.id]);
    if(!item) throw new HttpError(404,'Обращение не найдено.');
    const g=await db.get('SELECT id,moves,white_invalid,black_invalid,rated,pace,white_id,updated_at FROM chess_games WHERE id=?',[item.game_id]);
    if(!g) throw new HttpError(404,'Партия не найдена.');
    const invalid=item.white_id===item.player_id?g.white_invalid:g.black_invalid;
    const moves=JSON.parse(g.moves);
    const activity=await focusReport(db,item.game_id,item.player_id,item.player_id===item.white_id,moves.length);
    const pace=await paceHistory(db,item.player_id,g);
    const record=await db.get(`SELECT f.id,f.summary,f.details,f.priority,f.checked_at,f.watched,
      j.completed,j.requested,j.failures FROM chess_fair_jobs j
      LEFT JOIN chess_fair_reports f ON f.game_id=j.game_id AND f.player_id=? WHERE j.game_id=?`,
      [item.player_id,item.game_id]);
    const fair=record?.id?{id:record.id,checked:record.checked_at,priority:record.priority,watched:!!record.watched,
      ...JSON.parse(record.summary),...JSON.parse(record.details)}:null;
    const queue=record && record.requested>record.completed ? (record.failures?'retry':'pending') : null;
    res.json({item,invalid,moves:moves.map(({at,...m})=>m),activity,pace,fair,queue});
  });
  r.get('/mine',ah(async(req,res)=>res.json({items:await myGameChecks(db,req.user.id)})));
  r.get('/reports/:id',detail(true));
  r.get('/:id',detail(false));
  r.post('/reports/:id/recheck',rbac.require('games.moderate'),perMinute(4),ah(async(req,res)=>{
    const item=await db.get(reportQuery+' WHERE f.id=? AND '+unrelated,[caseId(req),req.user.id,req.user.id]);
    if(!item) throw new HttpError(404,'Обращение не найдено.');
    if(item.state!=='finished' || !item.finished) throw new HttpError(409,'Разбор доступен после окончания партии.');
    const now=nowIso();
    const {changes}=await db.run(`UPDATE chess_fair_jobs SET recheck_at=?,requested=requested+1,next_at=?,failures=0
      WHERE game_id=? AND recheck_at IS NULL AND requested=completed`,[now,now,item.game_id]);
    if(!changes) throw new HttpError(409,'Повторная проверка уже запрошена.');
    await audit({actor:req.user.id,event:'admin_chess_recheck',target:item.player_id,ip:req.ip,meta:{reportId:item.report_id}});
    ctx.fair.kick();
    res.status(202).json({ok:true});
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
