import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { startServer, Client } from './helpers.js';
import { hotp,newSecret,sealSecret,hashRecovery,newRecoveryCodes } from '../server/totp.js';
import { evaluateRisk } from '../server/adam.js';

for(const kind of ['sqlite','pg']) test('owner lock, proof and recovery '+kind,async t=>{
  const s=await startServer(kind);
  t.after(()=>s.close());
  const owner=new Client(s),other=new Client(s);
  await owner.login(s.cfg.adminEmail,s.cfg.adminPassword);
  await other.register('cobalt');
  const g=(await other.post('/games/start',{mode:'bot'})).data;
  const socket=await other.connect();
  const closed=once(socket,'close');
  const post=(name,data,cookie=owner.cookie,agent='test')=>fetch(s.origin+'/control/'+name,{
    method:'POST',headers:{cookie,'user-agent':agent,'Content-Type':'application/json','X-Requested-With':'gamevault'},
    body:JSON.stringify(data)});
  const secret=newSecret(),step=Math.floor(Date.now()/30000);
  const body={mode:kind==='pg'?'blackout':'maintenance',password:s.cfg.adminPassword,
    key:'1'.repeat(48),revision:0,policy:'freeze',sensitivity:'normal',code:hotp(secret,step)};
  assert.equal((await post('update',body,other.cookie)).status,403);
  assert.equal((await post('update',body)).status,403);
  await s.db.run("UPDATE users SET totp_enabled=1,totp_secret=? WHERE role='owner'",[sealSecret(s.cfg,secret)]);
  const prepared=await post('prepare',{mode:body.mode,revision:0});
  assert.equal(prepared.status,200);
  Object.assign(body,await prepared.json());
  body.confirm=body.key.slice(-6);
  const response=await post('update',body);
  assert.equal(response.status,200);
  assert.equal((await closed)[0],4012);
  assert.equal((await fetch(s.origin+'/healthz')).status,200);
  assert.equal((await fetch(s.origin+'/control')).status,200);
  assert.equal((await fetch(s.origin+'/')).status,503);
  assert.equal((await other.get('/games')).status,503);
  assert.equal((await owner.get('/admin/settings')).status,503);
  assert.equal((await other.login('cobalt')).status,503);
  assert.equal(await s.app.locals.ctx.fair.take(),false);
  await s.app.locals.maintenance.tick();
  const device=response.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('open',{...body,revision:1},device)).status,403);
  const proof={revision:1,password:body.password,code:hotp(secret,step+1)};
  assert.equal((await post('open',proof,'','changed')).status,403);
  const restore=kind==='pg'?{...proof,key:body.key}:proof;
  assert.equal((await post('open',restore,kind==='pg'?'':device)).status,200);
  const resumed=(await other.get('/games/'+g.id)).data;
  assert.equal(resumed.version,g.version+1);
  assert.equal(Date.parse(resumed.deadline)-Date.parse(resumed.at),600000);
  assert.ok(resumed.deadline>g.deadline);
  const row=await s.db.get('SELECT * FROM site_control');
  assert.equal(row.recovery_hash,null);
  assert.equal(row.device_hash,null);
});

test('region sharing, fullscreen observations, off switch',async t=>{
  const s=await startServer();
  t.after(()=>s.close());
  const a=new Client(s),b=new Client(s);
  await a.register('knight'); await b.register('bishop');
  await a.post('/games/region',{region:'UA'});
  const start=c=>c.post('/games/start',{rated:true,mode:'quick'});
  await start(a);
  const g=(await start(b)).data;
  assert.equal(g.region,'UA');
  const url='/games/'+g.id;
  await a.post('/games/region',{region:null});
  assert.equal((await b.get(url)).data.region,null);
  const send=kind=>a.post(url+'/attention',{kind,ply:0});
  for(const kind of ['fullscreen','fullscreen','hidden','back']) assert.equal((await send(kind)).data.ok,true);
  const rows=await s.db.all('SELECT * FROM chess_attention');
  assert.equal(rows.length,1);
  assert.equal(rows[0].fullscreen_exit,1);
  assert.equal(rows[0].kind,'hidden');
  assert.equal((await a.get(url)).data.pause,null);
  await s.db.run("UPDATE site_control SET policy='off'");
  assert.equal((await send('blur')).data.ok,false);
});

test('risk policy requires gameplay and distinguishes permissions',()=>{
  const check=(policy,sensitivity,ids)=>evaluateRisk({summary:{n:9},priority:50,alert:false,
    details:{reliable:true,signals:ids.map(id=>({id}))}},{policy,sensitivity},4);
  assert.equal(check('freeze','high',[]),false);
  assert.equal(check('observe','high',['match','shift']),false);
  assert.equal(check('report','normal',['match','shift']),false);
  assert.equal(check('report','high',['match','shift']),true);
});

for(const kind of ['sqlite','pg']) test('separate recovery factors, no session issuance '+kind,async t=>{
  const s=await startServer(kind);
  t.after(()=>s.close());
  const owner=new Client(s);
  await owner.login(s.cfg.adminEmail,s.cfg.adminPassword);
  const secret=newSecret(), password=s.cfg.adminPassword;
  const [code]=newRecoveryCodes();
  await s.db.run("UPDATE users SET totp_enabled=1,totp_secret=? WHERE role='owner'",[sealSecret(s.cfg,secret)]);
  await s.db.run("INSERT INTO recovery_codes(user_id,code_hash) SELECT id,? FROM users WHERE role='owner'",[hashRecovery(code)]);
  const post=(name,body,cookie='')=>fetch(s.origin+'/control/'+name,{method:'POST',
    headers:{cookie,'Content-Type':'application/json','X-Requested-With':'gamevault'},body:JSON.stringify(body)});
  const plan={mode:'blackout',revision:0};
  assert.equal((await post('prepare',plan)).status,403);
  const keyset=await (await post('prepare',plan,owner.cookie)).json();
  const lock={...plan,...keyset,password,confirm:keyset.key.slice(-6),code:hotp(secret,Math.floor(Date.now()/30000))};
  assert.equal((await post('update',{...lock,mode:'maintenance'},owner.cookie)).status,409);
  assert.equal((await post('update',{...lock,confirm:''},owner.cookie)).status,400);
  assert.equal((await post('update',lock,owner.cookie)).status,200);
  const landing=await fetch(s.origin+'/');
  assert.equal(landing.status,503);
  assert.match(await landing.text(),/href="\/control"/);
  const check=async()=>s.db.get('SELECT used_at FROM recovery_codes');
  const data={revision:1,recovery:true,code,password,key:keyset.key};
  assert.equal((await post('open',{...data,key:''})).status,403);
  assert.equal((await post('open',{...data,code:'wrong'})).status,403);
  assert.equal((await post('open',{...data,password:'invalid'})).status,403);
  assert.equal((await check()).used_at,null);
  const r=await post('open',data);
  assert.equal(r.status,200);
  assert.ok((await check()).used_at);
  assert.ok(!(r.headers.get('set-cookie')||'').includes(s.cfg.session.cookieName+'='));
  const logs=JSON.stringify(await s.db.all('SELECT meta FROM audit_log'));
  for(const value of [keyset.key,code,password]) assert.ok(!logs.includes(value));
});

test('legacy closure can still reopen with the saved key and current TOTP',async t=>{
  const s=await startServer();
  t.after(()=>s.close());
  const {hashToken}=await import('../server/auth.js');
  const key='f'.repeat(48),secret=newSecret();
  await s.db.run("UPDATE users SET totp_enabled=1,totp_secret=? WHERE role='owner'",[sealSecret(s.cfg,secret)]);
  await s.db.run(`UPDATE site_control SET mode='maintenance',revision=7,since_at=?,
    locked_by=(SELECT id FROM users WHERE role='owner'),device_hash=?,recovery_hash=?`,[new Date().toISOString(),hashToken('old'),hashToken(key)]);
  const state=await (await fetch(s.origin+'/control/state')).json();
  assert.deepEqual(state,{mode:'maintenance',revision:7,keyRequired:true});
  const open=await fetch(s.origin+'/control/open',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'gamevault'},
    body:JSON.stringify({key,password:s.cfg.adminPassword,code:hotp(secret,Math.floor(Date.now()/30000)),revision:7})});
  assert.equal(open.status,200);
});

test('owner policy updates, stale confirmation, network change and independent site modes',async t=>{
  const s=await startServer();
  t.after(()=>s.close());
  const owner=new Client(s),password=s.cfg.adminPassword;
  await owner.login(s.cfg.adminEmail,password);
  const secret=newSecret(), step=Math.floor(Date.now()/30000);
  await s.db.run("UPDATE users SET totp_enabled=1,totp_secret=? WHERE role='owner'",[sealSecret(s.cfg,secret)]);
  const call=(path,body,cookie=owner.cookie,ip='192.0.2.1')=>fetch(s.origin+'/control/'+path,{
    method:body?'POST':'GET',headers:{cookie,'Content-Type':'application/json','X-Requested-With':'gamevault','X-Forwarded-For':ip},
    body:body?JSON.stringify(body):undefined});
  const first={mode:'maintenance',revision:0};
  const pending=await (await call('prepare',first)).json();
  const policy={mode:'open',revision:0,password,policy:'observe',sensitivity:'high',code:hotp(secret,step-1)};
  assert.equal((await call('update',policy)).status,200);
  assert.equal((await fetch(s.origin+'/')).status,200);
  const state=await (await call('state')).json();
  assert.equal(state.history[0].action,'policy');
  assert.equal(state.revision,1);
  assert.equal((await call('update',{...first,...pending,confirm:pending.key.slice(-6),password,code:hotp(secret,step)})).status,409);
  const plan={...first,revision:1};
  const prepared=await (await call('prepare',plan)).json();
  const lock={...plan,...prepared,password,confirm:prepared.key.slice(-6),code:hotp(secret,step),policy:'off',sensitivity:'low'};
  const response=await call('update',lock);
  assert.equal(response.status,200);
  const device=response.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await s.db.get('SELECT policy,sensitivity FROM site_control').then(row=>({...row})),
    {policy:'observe',sensitivity:'high'});
  assert.equal((await (await call('state',null,device)).json()).keyRequired,false);
  assert.equal((await (await call('state',null,device,'192.0.2.2')).json()).keyRequired,true);
  const proof={password,code:hotp(secret,step+1),revision:2};
  assert.equal((await call('open',proof,device,'192.0.2.2')).status,403);
  assert.equal((await call('open',{...proof,key:prepared.key},device,'192.0.2.2')).status,200);
  assert.equal((await call('open',{...proof,key:prepared.key},device,'192.0.2.2')).status,409);
});
