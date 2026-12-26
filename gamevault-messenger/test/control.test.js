import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { startServer, Client } from './helpers.js';
import { hotp,newSecret,sealSecret } from '../server/totp.js';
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
  assert.equal((await post('open',body,device)).status,403);
  const proof={password:body.password,code:hotp(secret,step+1)};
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
