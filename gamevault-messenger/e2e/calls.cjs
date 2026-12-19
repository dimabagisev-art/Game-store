// Браузерная проверка версии 1.2.0: звонки (A↔B↔C), занятость, встречный вызов, история в чате, кошелёк и подарки.
// Запуск: node e2e/calls.cjs   (нужен Playwright + Chromium; медиа-устройства подменяются тестовыми)
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = 3979, BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const log = (...a) => console.log('•', ...a);
let failed = 0;
const check = (c, m) => { if (c) log('OK  ', m); else { failed++; console.log('FAIL', m); } };

(async () => {
  require('node:fs').mkdirSync(SHOTS, { recursive: true });
  const srv = spawn('node', ['server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT, SQLITE_PATH: ':memory:', BCRYPT_COST: '4', NODE_ENV: 'development', ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'OwnerPass-12345', ADMIN_USERNAME: 'owner' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const mk = async (viewport = { width: 1200, height: 800 }) => {
    const ctx = await browser.newContext({ viewport, locale: 'ru-RU', permissions: ['microphone', 'camera'] });
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    await page.goto(BASE);
    return page;
  };
  async function register(page, u) {
    await page.click('a[href="/register"]');
    await page.fill('[name=username]', u);
    await page.fill('[name=email]', `${u}@example.com`);
    await page.fill('[name=password]', 'Correct-Horse-9');
    await page.check('[name=acceptTerms]');
    await page.waitForTimeout(2700);
    await page.click('button[type=submit]');
    await page.waitForSelector('.app', { timeout: 15000 });
  }
  const openDm = async (page, name) => {
    await page.fill('.sb-head .search input', name);
    await page.click(`.list button.item:has-text("@${name}")`, { timeout: 8000 });
    await page.waitForSelector('.chat-head');
    await page.fill('.sb-head .search input', '');
  };
  const callBtn = (page) => page.click('.chat-head .icon-btn[title="Аудиозвонок"]');
  const toastSeen = (page, text, ms = 6000) => page.waitForSelector(`#toasts .toast:has-text("${text}")`, { timeout: ms }).then(() => true).catch(() => false);
  const phase = (page, ph, ms = 15000) => page.waitForSelector(`.call[data-phase="${ph}"]`, { timeout: ms }).then(() => true).catch(() => false);
  const noCall = (page, ms = 6000) => page.waitForSelector('.call', { state: 'detached', timeout: ms }).then(() => true).catch(() => false);
  const menu = async (page, label) => { await page.click('.sb-head .icon-btn[title="Меню"]'); await page.click(`.menu button:has-text("${label}")`); };
  try {
    const A = await mk(), B = await mk(), C = await mk();
    await register(A, 'alice'); await register(B, 'bobby'); await register(C, 'carol');
    await openDm(A, 'bobby');
    await openDm(C, 'alice');

    // ---- 1. A звонит B, B принимает, разговор
    await callBtn(A);
    check(await phase(B, 'incoming', 8000), 'B видит входящий звонок');
    check((await B.textContent('.call .cstatus')).includes('Входящий звонок'), 'надпись «Входящий звонок»');
    check(await phase(A, 'ringing-out', 8000), 'A видит «вызов» (исходящий)');
    await B.screenshot({ path: `${SHOTS}/c1-incoming.png` });
    await B.click('.call .acc');
    check(await phase(A, 'active') && await phase(B, 'active'), 'A и B разговаривают (WebRTC соединился)');
    await A.waitForTimeout(2200);
    check(/\d+:\d\d/.test(await A.textContent('.call .cstatus')), 'идёт таймер разговора');
    await A.screenshot({ path: `${SHOTS}/c2-active.png` });

    // ---- 2. C звонит A, пока A разговаривает
    await callBtn(C);
    check(await toastSeen(C, 'Пользователь разговаривает'), 'C: «Пользователь разговаривает»');
    check(await toastSeen(A, 'Пропущенный звонок от', 6000), 'A видит, что ему пытался позвонить C (пропущенный)');
    check(await noCall(C, 2500), 'у C экран звонка закрыт');

    // ---- 3. A завершает, C звонит снова — работает
    await A.click('.call .end');
    check(await noCall(B), 'у B звонок завершился');
    await A.waitForTimeout(500);
    await callBtn(C);
    check(await phase(A, 'incoming', 8000), 'после завершения C дозвонился до A (нет «залипшего» занят)');
    await A.click('.call .end'); // отклонить
    check(await toastSeen(C, 'Пользователь отклонил вызов'), 'C: «Пользователь отклонил вызов»');
    await C.waitForTimeout(500);

    // ---- 4. отмена вызывающим
    await callBtn(A);
    check(await phase(B, 'incoming', 8000), 'B: входящий');
    await A.waitForTimeout(400);
    await A.click('.call .end');
    check(await toastSeen(B, 'Звонок отменён'), 'B: «Звонок отменён»');
    check(await noCall(B, 4000), 'экран входящего у B закрылся');

    // ---- 5. одновременный вызов (A и B жмут «позвонить» одновременно)
    await A.waitForTimeout(1200);
    await openDm(B, 'alice'); await B.waitForTimeout(300);
    await Promise.all([callBtn(A), callBtn(B)]);
    check(await phase(A, 'active', 20000) && await phase(B, 'active', 20000), 'встречный вызов: вместо «занят» оба оказались в одном разговоре');
    await A.click('.call .end');
    await noCall(B);

    // ---- 6. история в чате у обоих
    await A.waitForSelector('.callrow', { timeout: 5000 });
    const ca = await A.locator('.callrow').count();
    const cb = await B.locator('.callrow').count();
    check(ca >= 3 && ca === cb, `история звонков в чате у обоих (A: ${ca}, B: ${cb})`);
    check((await A.locator('.callrow').allTextContents()).some((x) => /Продолжительность: \d+ (сек|мин)/.test(x)), 'в записи есть продолжительность');
    check((await B.locator('.callrow').allTextContents()).some((x) => x.includes('Отменённый') || x.includes('Пропущенный')), 'у B есть «пропущенный» звонок');
    await A.screenshot({ path: `${SHOTS}/c3-history.png` });
    // повторный звонок по записи
    await noCall(A); await A.waitForTimeout(1000);
    await A.locator('.callrow').last().click();
    check(await phase(B, 'incoming', 8000), 'клик по записи звонит повторно');
    await B.click('.call .end'); await noCall(A);
    // перезагрузка и перелогин
    await A.reload(); await A.waitForSelector('.app'); await A.click('.list button.item:has-text("bobby")');
    await A.waitForSelector('.callrow', { timeout: 8000 });
    check(await A.locator('.callrow').count() >= ca, 'после перезагрузки страницы история сохранилась');
    await menu(A, 'Выйти'); await A.waitForSelector('[name=login]');
    await A.fill('[name=login]', 'alice'); await A.fill('[name=password]', 'Correct-Horse-9'); await A.click('button[type=submit]'); await A.waitForSelector('.app');
    await A.click('.list button.item:has-text("bobby")');
    await A.waitForSelector('.callrow', { timeout: 8000 });
    check(await A.locator('.callrow').count() >= ca, 'после выхода и повторного входа история сохранилась');

    // ---- 7. выход из аккаунта завершает звонок
    await callBtn(A); await phase(B, 'incoming', 8000); await B.click('.call .acc');
    await phase(A, 'active');
    await B.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'gamevault' } })); // выход из аккаунта посреди звонка
    check(await noCall(A, 8000), 'выход B из аккаунта завершил звонок у A');
    await B.waitForSelector('[name=login]', { timeout: 10000 }); await B.fill('[name=login]', 'bobby'); await B.fill('[name=password]', 'Correct-Horse-9'); await B.click('button[type=submit]'); await B.waitForSelector('.app');

    // ---- 8. кошелёк и подарки
    await menu(A, 'Кошелёк');
    await A.click('.modal button:has-text("Подарки, бонус и переводы GVC")');
    await A.waitForSelector('.walletcard');
    await A.waitForTimeout(900);
    check((await A.textContent('.walletcard .bignum')).trim() === '100', 'кошелёк: приветственный бонус 100 GVC');
    await A.click('.modal button:has-text("Забрать ежедневный бонус")');
    await A.waitForTimeout(1200);
    check((await A.textContent('.walletcard .bignum')).trim() === '125', 'кошелёк: ежедневный бонус +25');
    check(await A.locator('.modal .hrow.tx').count() >= 2, 'история операций в кошельке');
    await A.screenshot({ path: `${SHOTS}/c4-wallet.png` });
    await A.keyboard.press('Escape');
    await A.click('.chat-head .icon-btn[title="Подарок"]');
    await A.waitForSelector('.gcard');
    check(await A.locator('.gcard').count() >= 10, 'каталог подарков загружен');
    await A.screenshot({ path: `${SHOTS}/c5-catalog.png` });
    await A.click('.gcard:has-text("Роза")');
    // получатель выбран автоматически: каталог открыт из чата с bobby
    await A.fill('.modal textarea', 'С праздником!');
    await A.click('.modal button:has-text("Отправить за 10 GVC")');
    check(await B.waitForSelector('.giftfx.recv', { timeout: 8000 }).then(() => true).catch(() => false), 'B увидел анимацию получения подарка');
    await B.screenshot({ path: `${SHOTS}/c6-receive.png` });
    check((await B.textContent('.giftfx.recv')).includes('С праздником!'), 'сообщение к подарку показано');
    await B.click('.giftfx.recv .btn.sec');
    await B.click('.list button.item:has-text("alice")');
    await B.waitForSelector('.giftrow', { timeout: 6000 }).catch(() => {});
    check(await B.locator('.giftrow').count() > 0, 'подарок виден в ленте чата у получателя');
    await menu(B, 'Подарки'); await B.click('.modal button:has-text("Моя коллекция")');
    const gc = B.locator('.overlay').last().locator('.gcard:has-text("Роза")').first();
    await gc.waitFor();
    check(true, 'подарок в коллекции получателя');
    await gc.click();
    await B.screenshot({ path: `${SHOTS}/c7-gift.png` });
    await B.keyboard.press('Escape');

    // ---- 9. мобильная вёрстка
    await A.keyboard.press('Escape');
    const M = A; await M.setViewportSize({ width: 390, height: 780 }); await M.waitForTimeout(500);
    await M.waitForSelector('.callrow', { timeout: 8000 });
    await M.screenshot({ path: `${SHOTS}/c8-mobile-chat.png` });
    await M.click('.chat-head .icon-btn.back');
    await menu(M, 'Кошелёк'); await M.click('.modal button:has-text("Подарки, бонус и переводы GVC")'); await M.waitForSelector('.walletcard');
    const ov = await M.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    check(ov, 'мобильный экран: нет горизонтальной прокрутки');
    await M.screenshot({ path: `${SHOTS}/c9-mobile-wallet.png` });

    const errs = [...A.errors, ...B.errors, ...C.errors, ...M.errors];
    check(errs.length === 0, 'нет ошибок JS в консоли' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  } catch (e) { failed++; console.log('FAIL исключение:', e.message.split('\n').slice(0, 3).join(' | ')); }
  await browser.close(); srv.kill();
  console.log(failed ? `\nПровалено: ${failed}` : '\nВсе проверки пройдены');
  process.exit(failed ? 1 : 0);
})();
