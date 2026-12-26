import bcrypt from 'bcryptjs';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createHmac } from 'node:crypto';
import { hashToken, newToken } from './auth.js';
import { ah, bad, HttpError, nowIso } from './util.js';
import { openSecret, verifyTotp } from './totp.js';
import { csrfGuard, limiter } from './security.js';

export const state = db => db.get('SELECT * FROM site_control WHERE id=1');
export const locked = async db => (await state(db))?.mode !== 'open';
const denied = () => new HttpError(403,'Проверьте пароль, новый код 2FA и резервный ключ при смене устройства или сети.');

// Keep both the deadline and the origin used to charge thinking time in sync.
async function restoreClocks(tx, since) {
  const delay = Math.max(0, Date.now() - Date.parse(since));
  const shift = value => value && new Date(Date.parse(value) + delay).toISOString();
  const rows = await tx.all("SELECT id,deadline,updated_at,bot_due,hold_until FROM chess_games WHERE state IN ('waiting','active') AND deadline>?",[since]);
  for (const g of rows) {
    await tx.run(`UPDATE chess_games SET updated_at=?,deadline=?,bot_due=?,hold_until=?,version=version+1 WHERE id=?`,
      [shift(g.updated_at),shift(g.deadline),shift(g.bot_due),g.hold_until>since?shift(g.hold_until):g.hold_until,g.id]);
  }
}

export async function mountControl(app,ctx,dir) {
  ctx.suspended=await locked(ctx.db);
  const {db,cfg,sessions,hub,audit} = ctx;
  const cookie = cfg.isProd ? '__Host-gv-control' : 'gv-control';
  const digest = value => createHmac('sha256',cfg.secret).update(value || '').digest('hex');
  const ownerOnly = (req,res,next) => req.user?.role==='owner' ? next() : next(denied());
  const router = express.Router();
  router.use((req,res,next)=>{ res.set('Cache-Control','no-store'); next(); });
  router.get('/',(req,res)=>res.sendFile('control.html',{root:dir}));
  router.get('/panel.js',(req,res)=>res.sendFile('js/control.js',{root:dir}));
  router.get('/panel.css',(req,res)=>res.sendFile('css/control.css',{root:dir}));
  router.use(cookieParser(),express.json({limit:'3kb'}),csrfGuard(cfg));
  router.get('/state',ah(async(req,res)=>{
    const s=await state(db);
    if(s.mode!=='open') return res.json({mode:s.mode});
    const u=await sessions.userFromToken(req.cookies[sessions.cookieName]);
    if(u?.role!=='owner') throw denied();
    res.json({mode:s.mode,policy:s.policy,sensitivity:s.sensitivity,revision:s.revision,totp:!!u.totp_enabled});
  }));
  const limit = limiter({windowMs:300000,limit:8});
  async function authenticate(req,id,s) {
    const user=await db.get("SELECT * FROM users WHERE id=? AND role='owner' AND status='active'",[id]);
    const {password,code}=req.body||{};
    const step=user?.totp_enabled && typeof code==='string' && /^\d{6}$/.test(code)
      ? verifyTotp(openSecret(cfg,user.totp_secret),code) : null;
    if(!user || typeof password!=='string' || !(await bcrypt.compare(password,user.password_hash)) ||
        step===null || step<=Number(user.totp_last_step)) {
      await audit({event:'control_denied',ip:req.ip});
      throw denied();
    }
    const previous=await db.get("SELECT actor_id,ip FROM audit_log WHERE event IN ('control_update','control_open') ORDER BY id DESC LIMIT 1");
    const network=digest(req.ip), agent=digest(req.get('user-agent'));
    const risk={accountChanged:!!previous && previous.actor_id!==id,
      ipChanged:s.network_hash ? network!==s.network_hash : !!previous && previous.ip!==req.ip,
      agentChanged:!!s.agent_hash && s.agent_hash!==agent,
      deviceChanged:!!s.device_hash && hashToken(String(req.cookies[cookie]||''))!==s.device_hash};
    if(s.mode!=='open' && Object.values(risk).some(Boolean) && hashToken(String(req.body.key||''))!==s.recovery_hash) {
      await audit({event:'control_recovery_required',ip:req.ip,meta:risk});
      throw denied();
    }
    return {risk,network,agent,async consume(tx){
      const r=await tx.run(`UPDATE users SET totp_last_step=? WHERE id=? AND role='owner' AND status='active'
        AND totp_enabled=1 AND totp_secret=? AND password_hash=? AND totp_last_step<?`,
        [step,id,user.totp_secret,user.password_hash,step]);
      if(!r.changes) throw denied();
    }};
  }
  const conflict=()=>new HttpError(409,'Состояние изменилось. Обновите страницу.');
  router.post('/update',limit,ah(async(req,res,next)=>{
    if(await locked(db)) throw conflict();
    next();
  }),sessions.attach,ownerOnly,ah(async(req,res)=>{
    const s=await state(db), {mode,policy,sensitivity,key,revision}=req.body||{};
    if(s.mode!=='open' || revision!==s.revision) throw conflict();
    const closing=mode!=='open';
    if(!['open','maintenance','blackout'].includes(mode) || !['off','observe','report','freeze'].includes(policy) ||
       !['low','normal','high'].includes(sensitivity) ||
       (closing && (typeof key!=='string'||!/^[a-f0-9]{48}$/.test(key)))) throw bad('Проверьте настройки и резервный ключ.');
    const id=req.user.id, proof=await authenticate(req,id,s), token=newToken();
    await db.tx(async tx=>{
      await proof.consume(tx);
      const r=await tx.run(`UPDATE site_control SET mode=?,since_at=?,locked_by=?,device_hash=?,recovery_hash=?,
        network_hash=?,agent_hash=?,policy=?,sensitivity=?,revision=revision+1 WHERE id=1 AND revision=? AND mode='open'`,
        [mode,closing?nowIso():null,closing?id:null,closing?hashToken(token):null,closing?hashToken(key):null,
          closing?proof.network:null,closing?proof.agent:null,policy,sensitivity,revision]);
      if(!r.changes) throw conflict();
    });
    if(closing) {
      res.cookie(cookie,token,{secure:cfg.isProd,httpOnly:true,sameSite:'strict',path:'/',maxAge:86400000*90});
      ctx.suspended=true;
      const calls=ctx.calls.suspend();
      hub.suspend();
      await calls;
    }
    await audit({actor:id,event:'control_update',ip:req.ip,meta:{mode,policy,sensitivity,...proof.risk}});
    res.json({ok:true});
  }));
  // No general login or session issuance during maintenance.
  router.post('/open',limit,ah(async(req,res)=>{
    const s=await state(db);
    if(s.mode==='open') throw conflict();
    const proof=await authenticate(req,s.locked_by,s);
    await db.tx(async tx=>{
      await proof.consume(tx);
      const r=await tx.run(`UPDATE site_control SET mode='open',since_at=NULL,locked_by=NULL,device_hash=NULL,
        recovery_hash=NULL,network_hash=NULL,agent_hash=NULL,revision=revision+1 WHERE id=1 AND revision=?`,[s.revision]);
      if(!r.changes) throw conflict();
      await restoreClocks(tx,s.since_at);
    });
    await audit({actor:s.locked_by,event:'control_open',ip:req.ip,meta:proof.risk});
    ctx.suspended=false;
    ctx.fair.kick();
    res.json({ok:true});
  }));
  router.use((req,res)=>res.sendStatus(404));
  app.use('/control',router);
  app.use(ah(async(req,res,next)=>{
    // The single-process hub tracks closure locally. Recheck all API requests
    // and navigations in the DB, but do not add a round trip per JS module.
    if(!ctx.suspended && req.method==='GET' && /^\/(js|css|vendor)\/[a-z0-9_.-]+$/i.test(req.path)) return next();
    const {mode}=await state(db);
    if(mode==='open') return next();
    res.set('Cache-Control','no-store').status(503);
    const error=mode==='maintenance'?'Технические работы. Попробуйте позже.':'Сайт закрыт.';
    if(mode==='maintenance') res.set('Retry-After','300');
    if(/^\/api(\/|$)/i.test(req.path)) return res.json({code:'site_closed',error});
    const link='</h1><a href="/">Reload</a></main>';
    res.type('html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/control/panel.css"><main><small>GAMEVAULT</small><h1>'+error+link);
  }));
}
