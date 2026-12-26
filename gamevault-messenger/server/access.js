import {createHash,createHmac} from 'node:crypto';
import {HttpError,nowIso,bad} from './util.js';
import {isStaff} from './rbac.js';

const day=86400000;
export const deviceTag=token=>createHash('sha256').update('dev:'+token).digest('hex');
export const tag=(cfg,type,value)=>createHmac('sha256',cfg.secret).update('access/'+type+'/'+value).digest('hex');
export function keysFor(cfg,ip,cookies){
  const token=cookies?.[cfg.session.cookieName+'d'];
  return {ip:ip?tag(cfg,'ip',ip.replace(/^::ffff:/,'')):null,
    device:typeof token==='string' && token.length>=20 && token.length<=100 ? deviceTag(token):null};
}

// The device list and still-active sessions may overlap. A user may forget a
// browser for login notifications while its session is still active.
const devicesSql=`SELECT device_hash FROM known_devices WHERE user_id=?
  UNION SELECT device_hash FROM sessions WHERE user_id=? AND expires_at>? AND device_hash IS NOT NULL`;
export async function bindBanDevices(tx,sanctionId,uid,created,expires,ownerOnly=false){
  const limit=new Date(Date.parse(created)+90*day).toISOString();
  const until=expires && expires<limit?expires:limit;
  const now=nowIso();
  if(until<=now) return [];
  // Take one snapshot before deleting sessions. Only signed-in browsers are
  // included. Failed login attempts must not add unrelated devices.
  const rows=await tx.all(`INSERT INTO access_rules(sanction_id,kind,tag,until_at,owner_only)
    SELECT ?,'device',device_hash,?,? FROM (${devicesSql}) AS devices WHERE device_hash IS NOT NULL
    ON CONFLICT(sanction_id,kind,tag) DO NOTHING RETURNING tag`,
    [sanctionId,until,ownerOnly?1:0,uid,uid,now]);
  return rows.map(r=>r.tag);
}

export async function backfillBanDevices(tx,status='active'){
  const now=nowIso();
  const bans=await tx.all(`SELECT s.id,s.user_id,s.created_at,s.expires_at
    FROM sanctions s JOIN users u ON u.id=s.user_id WHERE s.kind='ban' AND u.role<>'owner'
    AND u.status=? AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at>?)
    AND s.created_at>?`,[status,now,new Date(Date.now()-90*day).toISOString()]);
  for(const ban of bans) await bindBanDevices(tx,ban.id,ban.user_id,ban.created_at,ban.expires_at,status==='deleted');
}

// Only exact, recent matches. Never take raw identifiers from a moderation request.
export async function availableKeys(db,cfg,uid){
  const since=n=>new Date(Date.now()-n*day).toISOString();
  const login=await db.get(`SELECT ip FROM audit_log WHERE actor_id=? AND event IN ('login_ok','register')
    AND created_at>? AND ip IS NOT NULL AND ip<>'ip-removed' ORDER BY id DESC LIMIT 1`,[uid,since(7)]);
  const devices=await db.all(devicesSql,[uid,uid,nowIso()]);
  const u=await db.get('SELECT verified_phone_tag FROM users WHERE id=?',[uid]);
  return {ip:login?[keysFor(cfg,login.ip).ip]:[],device:devices.map(x=>x.device_hash),
    phone:u?.verified_phone_tag?[u.verified_phone_tag]:[]};
}

export async function rulesFor(db,cfg,uid,scope){
  const types={device:['device'],ip:['ip'],both:['ip','device'],phone:['phone'],all:['ip','phone']};
  if(!Object.hasOwn(types,scope)) throw bad('Проверьте тип блокировки.');
  const keys=await availableKeys(db,cfg,uid);
  if(types[scope].some(k=>!keys[k].length)) throw bad('Нет подтверждённых данных для этого типа блокировки.');
  return types[scope].filter(kind=>kind!=='device').flatMap(kind=>keys[kind].map(value=>({kind,value,
    limit:new Date(Date.now()+(kind==='ip'?1:90)*day).toISOString()})));
}

export async function linkedBan(db,keys,user=null){
  if(user && isStaff(user.role)) return null;
  const values=[keys.ip,keys.device,keys.sessionDevice,user?.verified_phone_tag||keys.phone].filter(Boolean);
  if(!values.length) return null;
  const now=nowIso();
  return db.get(`SELECT s.id,r.until_at AS expires_at FROM access_rules r JOIN sanctions s ON s.id=r.sanction_id
    WHERE r.tag IN (${values.map(()=>'?').join(',')}) AND r.until_at>? AND s.kind='ban' AND s.revoked_at IS NULL
    AND (s.expires_at IS NULL OR s.expires_at>?) AND NOT EXISTS
      (SELECT 1 FROM access_exceptions e WHERE e.sanction_id=s.id AND e.user_id=?)
    ORDER BY r.until_at DESC,s.id DESC LIMIT 1`,[...values,now,now,user?.id??0]);
}
export const linkedReason='На эту сеть, устройство или подтверждённый номер действует ограничение.';
export function rejectSignup(){
  throw new HttpError(403,linkedReason,undefined,'access_limited');
}
