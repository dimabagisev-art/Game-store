import {HttpError,nowIso} from './util.js';
import {newToken,hashToken} from './auth.js';
import {createReport} from './routes/reports.js';
import {linkedBan,linkedReason,keysFor} from './access.js';

// No login session is issued to someone appealing a restriction. A short-lived,
// single-use ticket lets the form submit without holding the account password.
export function createAppeals({db,cfg,sanctions,audit}){
  const pending=new Map();
  const keyOf=req=>keysFor(cfg,req.ip,req.cookies);
  async function restriction(req,user){
    const direct=(await sanctions.active(user.id)).ban;
    if(direct) return direct;
    const rule=await linkedBan(db,keyOf(req),user);
    return rule && {...rule,linked:true,reason:linkedReason};
  }
  const latest=(tx,uid,sid)=>tx.get(`SELECT id,status,updated_at,resolution_note FROM reports
    WHERE reporter_id=? AND sanction_id=? AND category='appeal' ORDER BY id DESC LIMIT 1`,[uid,sid]);

  async function blocked(req,user,ban){
    const prior=await latest(db,user.id,ban.id);
    let appeal=null;
    if(prior){
      const events=await db.all(`SELECT kind,note,created_at FROM report_events WHERE report_id=?
        AND kind IN ('reply','evidence_request','evidence') ORDER BY id DESC LIMIT 8`,[prior.id]);
      appeal={id:prior.id,status:prior.status,updatedAt:prior.updated_at,events:events.reverse(),
        note:['resolved','dismissed'].includes(prior.status)?prior.resolution_note:null};
    }
    for(const [k,v] of pending) if(v.until<=Date.now()) pending.delete(k);
    if(pending.size>=512) pending.delete(pending.keys().next().value);
    const ticket=newToken();
    pending.set(hashToken(ticket),{uid:user.id,sid:ban.id,ip:keyOf(req).ip,until:Date.now()+600000});
    await audit({actor:user.id,event:'login_blocked_ban',ip:req.ip,meta:{linked:!!ban.linked}});
    throw new HttpError(403,'Аккаунт заблокирован.',undefined,'banned',
      {ban:{reason:ban.reason,expiresAt:ban.expires_at,linked:!!ban.linked,appeal,ticket}});
  }

  async function submit(req,text,user=null){
    let sid;
    if(!user){
      const id=hashToken(String(req.body.ticket));
      const claim=pending.get(id);
      if(!claim||claim.until<=Date.now()||claim.ip!==keyOf(req).ip) throw new HttpError(401,'Повторите вход для отправки обращения.');
      pending.delete(id);
      sid=claim.sid;
      user=await db.get("SELECT id,role,verified_phone_tag FROM users WHERE id=? AND status='active'",[claim.uid]);
    }
    const ban=user && await restriction(req,user);
    if(!ban || (sid && ban.id!==sid)) throw new HttpError(400,'Ваш аккаунт не заблокирован.');
    const evidence=req.body?.evidence===true;
    const rid=await db.tx(async tx=>{
      // Serialize submissions for this account even when two tabs submit together.
      await tx.run('UPDATE users SET last_seen_at=last_seen_at WHERE id=?',[user.id]);
      const current=await latest(tx,user.id,ban.id);
      const open=current && ['new','reviewing'].includes(current.status);
      if(evidence && open && req.body.reportId===current.id){
        const n=await tx.get("SELECT COUNT(*) AS n FROM report_events WHERE report_id=? AND kind='evidence'",[current.id]);
        if(Number(n.n)>=5) throw new HttpError(429,'Дождитесь ответа модератора.');
        const now=nowIso();
        const updated=await tx.run("UPDATE reports SET updated_at=? WHERE id=? AND status IN ('new','reviewing')",[now,current.id]);
        if(!updated.changes) throw new HttpError(409,'Состояние изменилось. Обновите страницу.');
        await tx.run("INSERT INTO report_events(report_id,actor_id,kind,note,created_at) VALUES(?,?,'evidence',?,?)",[current.id,user.id,text,now]);
        return current.id;
      }
      if(open || evidence) throw new HttpError(409,'Ваша апелляция уже рассматривается.');
      const n=await tx.get("SELECT COUNT(*) AS n FROM reports WHERE reporter_id=? AND category='appeal' AND created_at>?",
        [user.id,new Date(Date.now()-86400000).toISOString()]);
      if(Number(n.n)>=3) throw new HttpError(429,'Дождитесь ответа модератора.');
      const id=await createReport(tx,{reporterId:user.id,reportedId:user.id,category:'appeal',details:text,sanctionId:ban.id});
      if(ban.linked || await tx.get('SELECT 1 AS n FROM access_rules WHERE sanction_id=? AND owner_only=1 AND until_at>?',[ban.id,nowIso()]))
        await tx.run("UPDATE reports SET linked_access=?,route='owner' WHERE id=?",[ban.linked?1:0,id]);
      return id;
    });
    await audit({actor:user.id,event:evidence?'appeal_evidence':'appeal_created',target:rid,ip:req.ip});
    return {ok:true,id:rid};
  }
  return {restriction,blocked,submit};
}
