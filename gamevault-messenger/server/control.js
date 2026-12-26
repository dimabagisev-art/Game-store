import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hashToken, newToken } from './auth.js';
import { ah, bad, HttpError, nowIso } from './util.js';
import { openSecret, verifyTotp, hashRecovery } from './totp.js';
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

const pages=fileURLToPath(new URL('./views/',import.meta.url));
const conflict = () => new HttpError(409,'Состояние изменилось. Обновите страницу.');
const proofError = code => new HttpError(403,denied().message,undefined,code);
const allowedModes = ['maintenance','blackout'];
const cleanKey = key => typeof key==='string' ? key.toLowerCase().replace(/[\s-]/g,'') : '';
const equal = (a,b) => typeof b==='string' && /^[0-9a-f]{64}$/.test(b) &&
  timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));

export async function mountControl(app,ctx,dir) {
  const {db,cfg,sessions,hub,audit}=ctx;
  ctx.suspended=await locked(db);
  const cookie=cfg.isProd?'__Host-gv-control':'gv-control';
  const digest=value=>createHmac('sha256',cfg.secret).update(value||'').digest('hex');
  const router=express.Router();
  const limit=limiter({windowMs:300000,limit:8});
  const checkOwner=ah(async(req,res,next)=>{
    if(await locked(db)) throw conflict();
    const u=await sessions.userFromToken(req.cookies[sessions.cookieName]);
    if(u?.role!=='owner'||!u.totp_enabled) throw denied();
    req.user=u;
    next();
  });
  router.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'});
    next();
  });
  router.get('/',(req,res)=>res.sendFile('control.html',{root:dir}));
  router.get('/panel.js',(req,res)=>res.sendFile('js/control.js',{root:dir}));
  router.get('/panel.css',(req,res)=>res.sendFile('css/control.css',{root:dir}));
  router.use(cookieParser(),express.json({limit:'3kb'}),csrfGuard(cfg));
  router.get('/state',ah(async(req,res)=>{
    const s=await state(db);
    if(s.mode!=='open') {
      // Only the browser that closed the site gets context about its own network.
      const trusted=equal(hashToken(String(req.cookies[cookie]||'')),s.device_hash);
      const keyRequired=!trusted || s.network_hash!==digest(req.ip) || s.agent_hash!==digest(req.get('user-agent'));
      return res.json({mode:s.mode,revision:s.revision,keyRequired});
    }
    const u=await sessions.userFromToken(req.cookies[sessions.cookieName]);
    if(u?.role!=='owner') throw denied();
    const recent=await db.all(`SELECT event,created_at,meta FROM audit_log
      WHERE event IN ('control_update','control_open') ORDER BY id DESC LIMIT 5`);
    const history=recent.map(({event,created_at,meta})=>{
      let info={};
      try { info=JSON.parse(meta)||{}; } catch {}
      return {at:created_at,action:event==='control_open'?'open':allowedModes.includes(info.mode)?info.mode:'policy'};
    });
    const restored=await db.all("SELECT updated_at FROM settings WHERE key LIKE 'ops_control_restored_%' AND value='open' ORDER BY updated_at DESC LIMIT 5");
    history.push(...restored.map(r=>({at:r.updated_at,action:'restored'})));
    history.sort((a,b)=>b.at.localeCompare(a.at));
    history.splice(5);
    const row=await db.get('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id=? AND used_at IS NULL',[u.id]);
    res.json({mode:s.mode,policy:s.policy,sensitivity:s.sensitivity,revision:s.revision,totp:!!u.totp_enabled,
      remaining:Number(row.n),history});
  }));

  // A ten-minute preparation is bound to this owner session, mode and revision.
  // Only its digest survives closure. No temporary secret in a URL or audit record.
  function signature(req,mode,revision,expires,key) {
    return digest(JSON.stringify(['site-close-v2',req.user.id,req.user.session_id,mode,revision,expires,key]));
  }
  router.post('/prepare',limiter({windowMs:300000,limit:15}),checkOwner,ah(async(req,res)=>{
    const {mode,revision}=req.body||{};
    const s=await state(db);
    if(s.mode!=='open'||s.revision!==revision||!allowedModes.includes(mode)) throw conflict();
    const key=randomBytes(24).toString('hex'),expires=Date.now()+600000;
    res.json({key,expires,ticket:signature(req,mode,revision,expires,key)});
  }));

  async function authenticate(req,id,s) {
    const u=await db.get(`SELECT password_hash,totp_enabled,totp_secret,totp_last_step FROM users
      WHERE id=? AND role='owner' AND status='active'`,[id]);
    const {password,code,recovery}=req.body||{};
    const fallback=s.mode!=='open' && recovery===true;
    async function fail(reason='credentials'){
      await audit({event:'control_denied',ip:req.ip,meta:{reason}});
      throw proofError(reason);
    }
    if(!u?.totp_enabled || !u.password_hash || typeof password!=='string' || password.length>200 ||
       typeof code!=='string' || code.length>32 || !await bcrypt.compare(password,u.password_hash)) return fail();
    let step;
    if(!fallback){
      step=verifyTotp(openSecret(cfg,u.totp_secret),code);
      if(step===null) return fail();
      if(step<=Number(u.totp_last_step)) return fail('code_used');
    }
    const previous=await db.get("SELECT actor_id,ip FROM audit_log WHERE event IN ('control_update','control_open') ORDER BY id DESC LIMIT 1");
    const network=digest(req.ip), agent=digest(req.get('user-agent'));
    const risk={accountChanged:!!previous && previous.actor_id!==id,
      ipChanged:s.network_hash ? network!==s.network_hash : !!previous && previous.ip!==req.ip,
      agentChanged:!!s.agent_hash && s.agent_hash!==agent,
      deviceChanged:!!s.device_hash && !equal(hashToken(String(req.cookies[cookie]||'')),s.device_hash)};
    if(s.mode!=='open' && (fallback || Object.values(risk).some(Boolean)) &&
       !equal(hashToken(cleanKey(req.body.key)),s.recovery_hash)) return fail('key_required');
    return {risk,network,agent,fallback,async consume(tx){
      // The second factor and the state change commit or roll back together.
      const match="id=? AND role='owner' AND status='active' AND totp_enabled=1 AND totp_secret=? AND password_hash=?";
      const args=[id,u.totp_secret,u.password_hash];
      if(fallback){
        const current=await tx.run(`UPDATE users SET totp_last_step=totp_last_step WHERE ${match}`,args);
        if(!current.changes) throw denied();
        const r=await tx.run('UPDATE recovery_codes SET used_at=? WHERE user_id=? AND code_hash=? AND used_at IS NULL',
          [nowIso(),id,hashRecovery(code)]);
        if(r.changes!==1) throw proofError('credentials');
      } else {
        const r=await tx.run(`UPDATE users SET totp_last_step=? WHERE ${match} AND totp_last_step<?`,[step,...args,step]);
        if(!r.changes) throw proofError('code_used');
      }
    }};
  }

  router.post('/update',limit,checkOwner,ah(async(req,res)=>{
    const s=await state(db), {mode,revision,ticket,expires,confirm}=req.body||{};
    if(s.mode!=='open'||revision!==s.revision) throw conflict();
    const closing=mode!=='open';
    let {policy,sensitivity}=req.body;
    const key=cleanKey(req.body.key);
    if(closing){
      if(!allowedModes.includes(mode)||!/^[a-f0-9]{48}$/.test(key)||!Number.isSafeInteger(expires)||
          expires<=Date.now()||!equal(signature(req,mode,revision,expires,key),ticket)) throw conflict();
      if(cleanKey(confirm)!==key.slice(-6)) throw bad('Проверьте настройки и резервный ключ.');
      // Closing the service never changes moderation permissions.
      policy=s.policy;
      sensitivity=s.sensitivity;
    } else if(!['off','observe','report','freeze'].includes(policy) ||
        !['low','normal','high'].includes(sensitivity)) throw bad('Проверьте настройки и резервный ключ.');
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

  router.post('/open',limit,ah(async(req,res)=>{
    const s=await state(db);
    if(s.mode==='open'||req.body?.revision!==s.revision) throw conflict();
    const proof=await authenticate(req,s.locked_by,s);
    try {
      await db.tx(async tx=>{
        await proof.consume(tx);
        const r=await tx.run(`UPDATE site_control SET mode='open',since_at=NULL,locked_by=NULL,device_hash=NULL,
          recovery_hash=NULL,network_hash=NULL,agent_hash=NULL,revision=revision+1 WHERE id=1 AND revision=? AND mode<>'open'`,[s.revision]);
        if(!r.changes) throw conflict();
        await restoreClocks(tx,s.since_at);
      });
    } catch(e) {
      if(e.status===403) await audit({event:'control_denied',ip:req.ip});
      throw e;
    }
    ctx.suspended=false;
    ctx.fair.kick();
    res.clearCookie(cookie,{secure:cfg.isProd,httpOnly:true,sameSite:'strict',path:'/'});
    await audit({actor:s.locked_by,event:'control_open',ip:req.ip,meta:{...proof.risk,recovery:proof.fallback}});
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
    res.type('html').sendFile(mode==='maintenance'?'maintenance.html':'blackout.html',{root:pages,acceptRanges:false,lastModified:false});
  }));
}
