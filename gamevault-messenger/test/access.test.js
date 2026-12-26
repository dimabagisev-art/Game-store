import test from 'node:test';
import assert from 'node:assert/strict';
import {startServer,Client} from './helpers.js';

const other={headers:{'X-Forwarded-For':'192.0.2.130'}};
const login=(client,login)=>client.post('/auth/login',{login,password:'Correct-Horse-9'},other);
const ban={kind:'ban',duration:'7d',scope:'both',reason:'Confirmed abusive activity'};
for(const kind of ['sqlite','pg']) test(kind+' linked restrictions and appeals',async t=>{
  const s=await startServer(kind);
  t.after(()=>s.close());
  const owner=new Client(s),target=new Client(s),peer=new Client(s);
  await owner.login(s.cfg.adminEmail,s.cfg.adminPassword);
  const id=(await target.register('target')).data.user.id;
  await peer.register('neighbour');
  const ws=await peer.connect();
  const path='/admin/users/'+id+'/sanction';
  assert.ok((await owner.post(path,ban)).status>=400);
  const result=await owner.post(path,{...ban,password:s.cfg.adminPassword});
  assert.equal(result.status,201,JSON.stringify(result.data));
  assert.equal((await owner.get('/admin/owner/overview')).data.safety.linked,1);
  assert.equal((await peer.get('/auth/me')).data.user,null);
  assert.ok(ws.readyState>=2);
  await assert.rejects(peer.connect(),/ws 40/);
  assert.equal((await new Client(s).register('newdevice')).data.code,'access_limited');
  assert.equal((await login(target,'neighbour')).data.ban.linked,true);
  assert.equal((await login(new Client(s),'neighbour')).status,200);
  assert.equal((await login(new Client(s),'target')).data.ban.linked,false);
  const client=new Client(s);
  const blocked=async()=> (await client.login('neighbour')).data.ban;
  const ticket=(await blocked()).ticket;
  const body={text:'I use the same shared network.',ticket};
  const r=await client.post('/auth/appeal',body);
  assert.equal(r.status,201,JSON.stringify(r.data));
  assert.equal((await client.post('/auth/appeal',body)).status,401);
  const report='/admin/reports/'+r.data.id;
  await owner.post(report+'/reply',{note:'private note',internal:true});
  await owner.post(report+'/reply',{note:'public reply'});
  const next=await blocked();
  assert.equal(next.appeal.status,'new');
  assert.deepEqual(next.appeal.events.map(x=>x.note),['public reply']);
  assert.equal((await client.post('/auth/appeal',{...body,ticket:next.ticket,evidence:true,reportId:r.data.id})).status,201);
  assert.equal((await owner.post(report+'/status',{status:'resolved',revoke:true})).status,400);
  assert.equal((await owner.post(report+'/status',{status:'resolved',revoke:true,note:'Shared access confirmed.'})).status,200);
  assert.equal((await client.login('neighbour')).status,200);
  assert.equal((await target.login('target')).data.ban.linked,false);
  assert.equal((await owner.post('/admin/sanctions/'+result.data.id+'/revoke',{reason:'Test completed'})).status,200);
  assert.equal((await target.login('target')).status,200);
});
test('verified phone requires approval and follows the account across browsers',async t=>{
  const service='VA'+'a'.repeat(32);
  const s=await startServer('sqlite',{phoneRequired:true,sms:{service,account:'AC'+'b'.repeat(32),token:'dummy'},
    smsFetch:async(url,{body})=>({ok:true,status:200,json:async()=>({service_sid:service,to:body.get('To'),
      status:url.endsWith('VerificationCheck') && body.get('Code')==='123456'?'approved':'pending'})})});
  t.after(()=>s.close());
  const c=new Client(s),owner=new Client(s);
  await owner.login(s.cfg.adminEmail,s.cfg.adminPassword);
  const phone='+12025550127';
  const ft=(await c.get('/auth/form-token')).data.token;
  assert.equal((await c.post('/auth/phone-code',{ft,phone})).status,200);
  assert.equal((await c.register('example1',{phone,sms:'123457'})).status,400);
  const id=(await c.register('example1',{phone,sms:'123456'})).data.user.id;
  const row=await s.db.get('SELECT verified_phone_tag FROM users WHERE id=?',[id]);
  assert.match(row.verified_phone_tag,/^[a-f0-9]{64}$/);
  assert.equal((await owner.post('/admin/users/'+id+'/sanction',{...ban,scope:'phone',password:s.cfg.adminPassword})).status,201);
  assert.equal((await new Client(s).register('example2',{phone,sms:'123456'})).data.code,'access_limited');
});
test('parallel DM fanout without fingerprints triggers a temporary restriction',async t=>{
  const s=await startServer();
  t.after(()=>s.close());
  const id=(await new Client(s).register('sender')).data.user.id;
  const {spam,sanctions}=s.app.locals.ctx;
  const user={id,role:'user',created_at:new Date().toISOString()};
  const results=await Promise.allSettled(Array.from({length:spam.limits.fanoutNew+2},(_,i)=>spam.checkMessage(user,{convKind:'dm',convId:i+1})));
  assert.equal(results.filter(x=>x.status==='rejected').length,3);
  assert.ok((await sanctions.active(id)).spam.expires_at);
});

for(const kind of ['sqlite','pg']) test(kind+' default ban covers every known browser and protects the owner',async t=>{
  const s=await startServer(kind);
  t.after(()=>s.close());
  const owner=new Client(s),first=new Client(s);
  const ownerId=(await owner.login(s.cfg.adminEmail,s.cfg.adminPassword)).data.user.id;
  const id=(await first.register('manybrowsers')).data.user.id;
  const peer=new Client(s);
  await peer.register('otheruser');
  const browsers=[first];
  for(let n=1;n<8;n++){
    const user=new Client(s);
    assert.equal((await user.login('manybrowsers')).status,200);
    browsers.push(user);
  }
  // A logged-out browser last seen over a month ago, and a forgotten browser
  // still signed in. Both should count exactly once.
  const {deviceTag,backfillBanDevices}=await import('../server/access.js');
  const cookie=s.cfg.session.cookieName+'d';
  const older=deviceTag(first.jar.get(cookie));
  await s.db.run('DELETE FROM sessions WHERE user_id=? AND device_hash=?',[id,older]);
  await s.db.run('UPDATE known_devices SET last_seen_at=? WHERE device_hash=?',[new Date(Date.now()-50*86400000).toISOString(),older]);
  const forgotten=deviceTag(browsers[1].jar.get(cookie));
  assert.equal((await browsers[1].del('/me/devices/'+forgotten.slice(0,16))).status,200);
  assert.equal((await owner.get('/admin/users/'+id)).data.access.device,8);
  const {sanctions}=s.app.locals.ctx;
  await assert.rejects(sanctions.issue({...ban,userId:ownerId,by:id}),{status:403});
  await assert.rejects(sanctions.issue({...ban,userId:id,by:id}),{status:403});
  const issued=await owner.post('/admin/users/'+id+'/sanction',{...ban,scope:'account'});
  assert.equal(issued.data.deviceCount,8);
  for(const browser of browsers){
    assert.equal((await browser.get('/auth/me')).data.user,null);
    assert.equal((await login(browser,'otheruser')).data.ban.linked,true);
  }
  assert.equal((await first.register('signupagain')).data.code,'access_limited');
  assert.equal((await new Client(s).login('manybrowsers')).data.ban.linked,false);
  assert.equal((await peer.get('/auth/me')).data.user.username,'otheruser');
  assert.equal((await first.login(s.cfg.adminEmail,s.cfg.adminPassword)).status,200);
  await owner.post('/admin/sanctions/'+issued.data.id+'/revoke',{reason:'Test cleanup'});
  assert.equal((await login(browsers[1],'otheruser')).status,200);
  const start=Date.now()-7*86400000;
  const insert=async uid=>s.db.get("INSERT INTO sanctions(user_id,kind,reason,created_at) VALUES(?,'ban','migration',?) RETURNING id",[uid,new Date(start).toISOString()]);
  const oldBan=await insert(id);
  const ownerBan=await insert(ownerId);
  await s.db.tx(backfillBanDevices);
  await s.db.tx(backfillBanDevices);
  const rows=await s.db.all('SELECT until_at FROM access_rules WHERE sanction_id=?',[oldBan.id]);
  assert.equal(rows.length,7);
  assert.ok(rows.every(x=>Date.parse(x.until_at)===start+90*86400000));
  assert.equal((await s.db.all('SELECT tag FROM access_rules WHERE sanction_id=?',[ownerBan.id])).length,0);
  await assert.rejects(sanctions.revoke(ownerBan.id,id,'invalid'),{status:403});
});

test('retained rules for deleted accounts can only be lifted with owner confirmation',async t=>{
  const s=await startServer();
  t.after(()=>s.close());
  const {backfillBanDevices}=await import('../server/access.js');
  const {deleteAccount}=await import('../server/accounts.js');
  const c=new Client(s),owner=new Client(s);
  const id=(await c.register('pastuser')).data.user.id;
  await owner.login(s.cfg.adminEmail,s.cfg.adminPassword);
  const ban=await s.db.get("INSERT INTO sanctions(user_id,kind,reason,created_at) VALUES(?,'ban','prior',?) RETURNING id",[id,new Date().toISOString()]);
  await deleteAccount(s.db,id);
  await s.db.tx(tx=>backfillBanDevices(tx,'deleted'));
  const overview=async()=> (await owner.get('/admin/owner/overview')).data.deletedBans;
  const items=await overview();
  assert.equal(items[0].id,ban.id);
  assert.equal(items[0].browsers,1);
  assert.equal((await c.register('tryagain')).data.code,'access_limited');
  const revoke=password=>owner.post('/admin/sanctions/'+ban.id+'/revoke',{reason:'Mistaken restriction',password});
  assert.equal((await revoke('')).status,403);
  assert.equal((await revoke(s.cfg.adminPassword)).status,200);
  assert.deepEqual(await overview(),[]);
  assert.equal((await s.db.get('SELECT status FROM users WHERE id=?',[id])).status,'deleted');
  assert.equal((await c.register('tryagain')).status,201);
});
