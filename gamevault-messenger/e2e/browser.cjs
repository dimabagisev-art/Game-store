// Браузерная проверка двумя аккаунтами: регистрация, E2EE-переписка, статусы, реакции, файлы, звонок, адаптив.
// Запуск: node e2e/browser.cjs  (нужен установленный Playwright/Chromium)
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = 3977, BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const log = (...a) => console.log('•', ...a);
let failed = 0;
const check = (c, m) => { if (c) log('OK  ', m); else { failed++; console.log('FAIL', m); } };

(async () => {
  const srv = spawn('node', ['server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT, SQLITE_PATH: ':memory:', BCRYPT_COST: '4', NODE_ENV: 'development' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const mk = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 780 }, locale: 'ru-RU', permissions: ['microphone', 'camera'], deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    page.on('console', (m) => process.env.DBG && /CLEAR/.test(m.text()) && console.log('  ', name, m.text())); page.on('websocket', (ws) => { ws.on('framesent', (f) => process.env.DBG && f.payload.includes('typing') && console.log('  ', name, 'SENT', f.payload)); ws.on('framereceived', (f) => process.env.DBG && f.payload.includes('typing') && console.log('  ', name, 'RECV', f.payload)); });
    await page.goto(BASE);
    return page;
  };
  async function register(page, u) {
    await page.click('text=Создать аккаунт');
    await page.fill('[name=username]', u);
    await page.fill('[name=email]', `${u}@example.com`);
    await page.fill('[name=password]', 'Correct-Horse-9');
    await page.check('[name=acceptTerms]');
    await page.waitForTimeout(2700); // «ловушка времени» против ботов
    await page.click('button[type=submit]');
    await page.waitForSelector('.app', { timeout: 15000 });
  }
  try {
    const A = await mk('alice'), B = await mk('bobby');
    await A.screenshot({ path: `${SHOTS}/01-login.png` });
    await register(A, 'alice'); await register(B, 'bobby');
    check(true, 'регистрация двух аккаунтов, ключи созданы');

    // Alice ищет Bobby и пишет
    await A.fill('.sb-head input[type=search]', 'bobby');
    await A.click('.list .item:has-text("@bobby")', { timeout: 10000 });
    await A.waitForSelector('.composer textarea');
    await A.fill('.composer textarea', 'Привет, Bobby! Секрет: 4815162342');
    await A.keyboard.press('Enter');
    await B.waitForSelector('.list .item:has-text("alice")', { timeout: 10000 });
    check((await B.locator('.list .item .badge').first().textContent()).trim() === '1', 'у Bobby счётчик непрочитанных = 1');
    await B.click('.list .item:has-text("alice")');
    await B.waitForSelector('.bubble:has-text("4815162342")');
    check(true, 'Bobby получил и расшифровал сообщение');
    await A.waitForSelector('.msg.out .ticks.read', { timeout: 8000 });
    check(true, 'у Alice статус «прочитано»');

    // сервер не видит открытый текст
    const leak = await A.evaluate(async () => { const r = await fetch('/api/conversations', { headers: { 'X-Requested-With': 'gamevault' } }); return (await r.text()).includes('4815162342'); });
    check(!leak, 'ответ сервера не содержит открытого текста');

    // ответ + реакция
    await B.fill('.composer textarea', 'Получил!'); await B.keyboard.press('Enter');
    await A.waitForSelector('.bubble:has-text("Получил!")');
    await A.locator('.msg:not(.out) .bubble').last().click({ button: 'right' });
    await A.click('.menu .emoji-row button >> nth=0');
    await B.waitForSelector('.react button:has-text("👍")', { timeout: 8000 });
    check(true, 'реакция доставлена');
    await A.locator('.msg.out .bubble').first().click({ button: 'right' });
    await A.click('.menu button:has-text("Изменить")');
    await A.fill('.composer textarea', 'Привет, Bobby! (исправлено)'); await A.keyboard.press('Enter');
    await B.waitForSelector('.bubble:has-text("исправлено")', { timeout: 8000 });
    check(await B.locator('.bubble:has-text("исправлено") .meta:has-text("изм.")').count() > 0, 'правка доставлена с пометкой «изм.»');

    // файл (картинка)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await A.setInputFiles('.composer input[type=file]', { name: 'dot.png', mimeType: 'image/png', buffer: png });
    await B.waitForSelector('.att img.pic', { timeout: 10000 });
    check(true, 'зашифрованная картинка доставлена и показана');

    // typing
    await A.waitForTimeout(2700);
    await A.fill('.composer textarea', 'пишу…');
    await B.waitForSelector('.chat-head .status.on:has-text("печатает")', { timeout: 5000 });
    check(true, 'индикатор «печатает…»');
    await A.fill('.composer textarea', '');

    // номер безопасности совпадает
    const num = async (p, who) => { await p.click('.chat-head .icon-btn[title="Ещё"]'); await p.click('.menu button:has-text("Номер безопасности")'); const t = await p.locator('.safety').textContent(); await p.keyboard.press('Escape'); return t; };
    const [na, nb] = [await num(A), await num(B)];
    check(na === nb && /^(\d{5} ){11}\d{5}$/.test(na), 'номера безопасности у обоих совпадают');

    await A.screenshot({ path: `${SHOTS}/02-chat-light.png` });
    await B.evaluate(() => { localStorage.setItem('gvm.theme', 'dark'); });
    await B.reload(); await B.waitForSelector('.app'); await B.click('.list .item:has-text("alice")');
    await B.waitForSelector('.bubble');
    await B.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await B.screenshot({ path: `${SHOTS}/03-chat-dark.png` });
    check((await B.locator('.bubble:has-text("исправлено")').count()) > 0, 'после перезагрузки история расшифровывается (ключ в IndexedDB)');

    // звонок
    await A.click('.chat-head .icon-btn[title="Видеозвонок"]');
    await B.waitForSelector('.call .ctl .acc', { timeout: 10000 });
    await B.screenshot({ path: `${SHOTS}/04-incoming-call.png` });
    await B.click('.call .ctl .acc');
    await A.waitForFunction(() => document.querySelector('.call .cinfo .hint')?.textContent.match(/^\d+:\d\d$/), null, { timeout: 20000 });
    await A.waitForTimeout(2500);
    const media = await A.evaluate(() => { const v = document.querySelector('.call video.remote'); return { w: v.videoWidth, tracks: v.srcObject?.getTracks().length }; });
    check(media.tracks >= 2 && media.w > 0, `WebRTC-звонок соединён (дорожек: ${media.tracks}, видео ${media.w}px)`);
    await A.screenshot({ path: `${SHOTS}/05-call.png` });
    await A.click('.call .ctl .end');
    await B.waitForSelector('.call', { state: 'detached', timeout: 8000 });
    check(true, 'звонок завершён у обеих сторон');

    // мобильный вид
    const M = A; // тот же контекст (ключи в IndexedDB этого браузера), но экран телефона
    await M.setViewportSize({ width: 390, height: 780 }); await M.reload(); await M.waitForSelector('.app');
    await M.click('.chat-head .back'); await M.waitForSelector('.sidebar .list .item');
    await M.screenshot({ path: `${SHOTS}/06-mobile-list.png` });
    await M.click('.list .item:not(.newsitem) >> nth=0'); await M.waitForSelector('.bubble'); await M.waitForTimeout(500);
    await M.screenshot({ path: `${SHOTS}/07-mobile-chat.png` });
    const overflow = await M.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    check(!overflow, 'нет горизонтальной прокрутки на телефоне');

    const errs = [...A.errors, ...B.errors, ...M.errors];
    check(errs.length === 0, 'нет ошибок в консоли браузера' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  } catch (e) { failed++; console.log('EXCEPTION', e.message.split('\n')[0]); try { for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: `${SHOTS}/err-${Date.now()}.png` }); } catch {} }
  await browser.close(); srv.kill();
  console.log(failed ? `\n${failed} проверок не пройдено` : '\nВсе браузерные проверки пройдены');
  process.exit(failed ? 1 : 0);
})();
