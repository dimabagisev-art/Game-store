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
    await page.selectOption('#mode','maintenance');
    await page.check('#saved');
    const key=await page.textContent('#secret');
    assert.equal(key.length,48);
    const step=Math.floor(Date.now()/30000);
    async function submit(counter){
      await page.fill('#password',s.cfg.adminPassword);
      await page.fill('#otp',hotp(secret,counter));
      await page.click('button');
    }
    await submit(step);
    await page.waitForSelector('#backup:not([hidden])');
    assert.equal((await fetch(s.origin+'/')).status,503);
    await submit(step+1);
    await page.waitForURL(s.origin+'/');
    assert.equal((await fetch(s.origin+'/')).status,200);
    console.log('OK owner maintenance and recovery');
  } finally { await browser.close();await s.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
