// Run against an isolated in-memory app, never the deployed site.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
  const {startServer,Client}=await import('../test/helpers.js');
  const {newSecret,sealSecret,hotp}=await import('../server/totp.js');
  const s=await startServer();
  const browser=await chromium.launch();
  try {
    const owner=new Client(s);
    await owner.login(s.cfg.adminEmail,s.cfg.adminPassword);
    const secret=newSecret();
    await s.db.run("UPDATE users SET totp_enabled=1,totp_secret=? WHERE role='owner'",[sealSecret(s.cfg,secret)]);
    const page=await browser.newPage({viewport:{width:360,height:780}});
    await page.context().addCookies([...owner.jar].map(([name,value])=>({name,value,url:s.origin})));
    page.setDefaultTimeout(6000);
    await page.goto(s.origin+'/control');
    await page.click('#check');
    await page.waitForFunction(()=>document.querySelector('#result').textContent.includes('доступна'));
    await page.click('#maintenance');
    await page.waitForSelector('#secret');
    const key=await page.textContent('#secret');
    assert.equal(key.length,48);
    const file=page.waitForEvent('download');
    await page.click('#download');
    const contents=await require('node:fs/promises').readFile(await (await file).path(),'utf8');
    assert.ok(contents.includes(key));
    await page.click('#next');
    await page.fill('#confirm',key.slice(-6));
    const step=Math.floor(Date.now()/30000);
    async function submit(counter){
      await page.fill('#password',s.cfg.adminPassword);
      await page.fill('#otp',hotp(secret,counter));
      await page.click('#submit');
    }
    await submit(step);
    await page.waitForFunction(()=>document.querySelector('#badge')?.textContent==='Закрыт');
    assert.equal(await page.isVisible('#password'),true);
    await page.goto(s.origin+'/');
    await page.waitForSelector('a[href="/control"]');
    await page.click('a[href="/control"]');
    await page.waitForSelector('#password');
    assert.equal(await page.isVisible('#backup'),false);
    await page.click('#switch');
    assert.ok(await page.isVisible('#backup'));
    assert.ok(await page.isVisible('#emergency'));
    await page.click('#switch');
    assert.equal((await fetch(s.origin+'/')).status,503);
    await submit(step+1);
    await page.waitForURL(s.origin+'/');
    assert.equal((await fetch(s.origin+'/')).status,200);
    console.log('OK owner maintenance and recovery');
  } finally { await browser.close();await s.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
