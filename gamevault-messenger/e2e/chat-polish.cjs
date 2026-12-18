// Проверка полировки чата: группировка сообщений, форматирование текста, окно «Прозрачность».
const { chromium } = require('playwright'); const { spawn } = require('node:child_process'); const path = require('node:path');
const PORT = 3983, BASE = `http://127.0.0.1:${PORT}`; const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
let failed = 0; const check = (c, m) => { if (c) console.log('• OK  ', m); else { failed++; console.log('FAIL', m); } };
(async () => {
  const srv = spawn('node', ['server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT, SQLITE_PATH: ':memory:', BCRYPT_COST: '4', NODE_ENV: 'development', ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'OwnerPass-12345', ADMIN_USERNAME: 'owner' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const b = await chromium.launch(); const errs = [];
  const mk = async (vp) => { const c = await b.newContext({ viewport: vp, locale: 'ru-RU' }); const p = await c.newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.goto(BASE); return p; };
  async function reg(p, u) { await p.click('text=Создать аккаунт'); await p.fill('[name=username]', u); await p.fill('[name=email]', `${u}@example.com`); await p.fill('[name=password]', 'Correct-Horse-9'); await p.check('[name=acceptTerms]'); await p.waitForTimeout(2700); await p.click('button[type=submit]'); await p.waitForSelector('.app', { timeout: 15000 }); }
  try {
    const A = await mk({ width: 1280, height: 800 }), B = await mk({ width: 390, height: 800 });
    await reg(A, 'alice'); await reg(B, 'bobby');
    await A.fill('.sb-head input[type=search]', 'bobby'); await A.click('.list .item:has-text("@bobby")'); await A.waitForSelector('.composer textarea');
    for (const t of ['Привет! Как дела?', 'Код: `npm test` и **важно** и ~~старое~~ и _курсив_', '||секрет||', '```\nconst a = 1;\n```']) { await A.fill('.composer textarea', t); await A.keyboard.press('Enter'); await A.waitForTimeout(250); }
    await A.waitForSelector('.fmt-code');
    check(await A.locator('.fmt-code').count() === 1 && await A.locator('.bubble b').count() >= 1 && await A.locator('.bubble s').count() === 1 && await A.locator('.bubble i').count() === 1, 'форматирование: код, жирный, зачёркнутый, курсив');
    check(await A.locator('.fmt-pre').count() === 1, 'блок кода');
    const hidden = await A.locator('.fmt-spoiler').evaluate((e) => getComputedStyle(e).color === 'rgba(0, 0, 0, 0)');
    await A.click('.fmt-spoiler'); check(hidden && await A.locator('.fmt-spoiler.open').count() === 1, 'спойлер скрыт и раскрывается по клику');
    check(await A.locator('.msg.cont').count() >= 3 && await A.locator('.msg.more').count() >= 3, 'сообщения одного автора сгруппированы');
    // защита от XSS
    await A.fill('.composer textarea', '<img src=x onerror=alert(1)> **<b>x</b>**'); await A.keyboard.press('Enter'); await A.waitForTimeout(400);
    check(await A.locator('.bubble img').count() === 0, 'HTML в сообщении не исполняется');
    await A.screenshot({ path: `${SHOTS}/cp1-chat.png` });
    // окно «Прозрачность»
    await A.click('.chat-head .enc-btn'); await A.waitForSelector('.tpr-cipher');
    const cipher = await A.textContent('.tpr-cipher'); const plain = await A.textContent('.tpr-plain');
    check(cipher.length > 50 && !cipher.includes('Привет') && plain.length > 0, 'окно «Прозрачность»: слева шифртекст, справа расшифровка');
    await A.screenshot({ path: `${SHOTS}/cp2-transparency.png` });
    await A.keyboard.press('Escape');
    check(errs.length === 0, 'нет ошибок JS' + (errs.length ? ': ' + errs[0] : ''));
  } catch (e) { failed++; console.log('FAIL исключение:', e.message.split('\n')[0]); }
  await b.close(); srv.kill(); console.log(failed ? `\nПровалено: ${failed}` : '\nВсе проверки полировки чата пройдены'); process.exit(failed ? 1 : 0);
})();
