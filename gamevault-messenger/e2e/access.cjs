// Only uses throwaway accounts on an isolated local server.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
  const {startServer,Client}=await import('../test/helpers.js');
  const s=await startServer();
  const browser=await chromium.launch();
  try{
    const owner=new Client(s),user=new Client(s);
    await owner.login(s.cfg.adminEmail,s.cfg.adminPassword);
    const id=(await user.register('appealtest')).data.user.id;
    const errors=[];
    const page=await browser.newPage({viewport:{width:375,height:812}});
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.goto(s.origin);
    await page.waitForSelector('[name=login]');
    await page.context().addCookies([...owner.jar].map(([name,value])=>({name,value,url:s.origin})));
    await page.evaluate(async()=>{
      const {S}=await import('/js/state.js');
      const {openAdmin}=await import('/js/admin.js');
      S.me=(await (await fetch('/api/auth/me')).json()).user;
      openAdmin();
    });
    await page.selectOption('.admin-select','owner');
    await page.waitForSelector('.admin-pane a[href="/control"]');
    await page.click('.admin-pane .stats button');
    await page.waitForSelector('[data-section=reports] select');
    assert.deepEqual(await page.locator('[data-section=reports] select').evaluateAll(els=>els.map(x=>x.value)),['open','appeal','']);
    await page.selectOption('.admin-select','users');
    await page.locator('tr.click').filter({hasText:'@appealtest'}).click();
    const scope=page.locator('select:has(option[value="both"])');
    await page.selectOption('select:has(option[value="ban"])','ban');
    await scope.selectOption('both');
    assert.ok(await scope.isVisible());
    await page.context().clearCookies();
    const ban=await owner.post('/admin/users/'+id+'/sanction',{kind:'ban',scope:'both',duration:'24h',reason:'Testing the appeal screen',password:s.cfg.adminPassword});
    assert.equal(ban.status,201);
    const signIn=async()=>{
      await page.goto(s.origin);
      await page.fill('[name=login]','appealtest');
      await page.fill('[name=password]','Correct-Horse-9');
      await page.click('form button[type=submit]');
      await page.waitForSelector('textarea[name=text]');
      assert.equal(await page.locator('[name=password]').count(),0);
    };
    await signIn();
    await page.fill('textarea[name=text]','Please review this restriction.');
    await page.click('.auth-card button.btn.block:not(.ghost)');
    await page.waitForSelector('.auth-card .ok:has-text("№")');
    await signIn();
    await page.waitForSelector('.auth-card section b:has-text("№")');
    assert.deepEqual(errors,[]);
    console.log('OK mobile owner panel, restriction choices, appeal and status');
  } finally {await browser.close();await s.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
