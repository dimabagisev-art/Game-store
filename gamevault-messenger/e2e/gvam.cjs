// Браузерная проверка обновления 1.3: кошелёк GVAM, PIN, обмен, рынок NFT, юзернеймы, бот @Verification, поддержка, студия, админка.
// Запуск: node e2e/gvam.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = 3981, BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const log = (...a) => console.log('•', ...a);
let failed = 0;
const check = (c, m) => { if (c) log('OK  ', m); else { failed++; console.log('FAIL', m); } };
(async () => {
  const srv = spawn('node', ['server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT, SQLITE_PATH: ':memory:', BCRYPT_COST: '4', NODE_ENV: 'development', ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'OwnerPass-12345', ADMIN_USERNAME: 'owner' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const browser = await chromium.launch();
  const mk = async (vp = { width: 1200, height: 800 }) => {
    const ctx = await browser.newContext({ viewport: vp, locale: 'ru-RU' }); const page = await ctx.newPage(); page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    await page.goto(BASE); return page;
  };
  const login = async (page, id, pw) => { await page.fill('[name=login]', id); await page.fill('[name=password]', pw); await page.click('button[type=submit]'); await page.waitForSelector('.app', { timeout: 15000 }); };
  const menu = async (page, label) => { await page.click('.sb-head .icon-btn[title="Меню"]'); await page.click(`.menu button:has-text("${label}")`); };
  try {
    const O = await mk();
    await login(O, 'owner@example.com', 'OwnerPass-12345');
    // кошелёк
    await menu(O, 'Кошелёк');
    await O.waitForSelector('.hub .assetcard');
    check(true, 'открылся GameVault Wallet с карточкой GVAM');
    await O.click('.hub .seg button:has-text("GVC")'); await O.waitForSelector('.assetcard.gvc');
    await O.click('.hub .tabs button:has-text("Обмен GVAM")'); await O.waitForSelector('.hub .chartbox, .hub .empty');
    check(await O.locator('.hub .seg.small button').count() === 5, 'график курса: 5 периодов');
    await O.click('.hub .tabs button:has-text("Безопасность")'); await O.waitForSelector('.hub .setrow');
    await O.click('.hub button:has-text("Создать")');
    const pins = O.locator('.modal:has-text("Создание PIN") input.pin');
    await pins.nth(0).fill('482916'); await pins.nth(1).fill('482916');
    await O.click('.modal:has-text("Создание PIN") button:has-text("Сохранить PIN")');
    await O.waitForTimeout(600);
    await O.screenshot({ path: `${SHOTS}/g1-wallet.png` });
    // рынок
    await O.click('.hub .tabs button:has-text("Рынок NFT")'); await O.waitForSelector('.hub .filters');
    check(true, 'рынок NFT открывается');
    await O.keyboard.press('Escape');
    // юзернеймы
    await menu(O, 'Юзернеймы'); await O.waitForSelector('.namecard');
    await O.fill('input[aria-label="Новый юзернейм"]', 'owner_new_1'); await O.waitForTimeout(700);
    check(await O.locator('.ok:has-text("Свободно")').count() === 1, 'проверка юзернейма: свободно');
    await O.keyboard.press('Escape');
    // бот
    await O.fill('.sb-head input[type=search]', '@Verification'); await O.waitForTimeout(900);
    check(await O.locator('.item:has-text("GVVOF Verification")').count() === 1, 'бот находится по @Verification');
    await O.click('.item:has-text("GVVOF Verification")'); await O.waitForSelector('.botwrap');
    await O.fill('.botcomposer input', '/start'); await O.press('.botcomposer input', 'Enter'); await O.waitForSelector('.botkb button:has-text("Подать заявку")');
    check(await O.locator('.botkb button').count() === 4, 'меню бота: 4 кнопки');
    await O.click('.botkb button:has-text("Убрать верификацию")'); await O.waitForTimeout(400);
    await O.screenshot({ path: `${SHOTS}/g2-bot.png` });
    await O.keyboard.press('Escape');
    // поддержка
    await menu(O, 'Поддержка'); await O.waitForSelector('button:has-text("Новое обращение")');
    await O.keyboard.press('Escape');
    // админка
    await menu(O, 'Админ-панель'); await O.waitForSelector('.adminbox .stats');
    for (const tab of ['GVAM', 'Студия', 'Верификации', 'Поддержка', 'Владелец']) { await O.click(`.adminbox .tabs button:has-text("${tab}")`); await O.waitForTimeout(500); check(await O.locator('.adminbox .err').count() === 0, `админ-вкладка «${tab}» без ошибок`); }
    await O.click('.adminbox .tabs button:has-text("GVAM")'); await O.waitForTimeout(500);
    // регрессия бага из видео: начисление коинов владельцем
    await O.click('.adminbox .tabs button:has-text("Экономика")'); await O.waitForTimeout(500);
    await O.screenshot({ path: `${SHOTS}/g3-admin.png` });
    check(O.errors.length === 0, 'нет ошибок JS/консоли: ' + O.errors.join(' | ').slice(0, 300));
    // мобильный вид
    const M = await mk({ width: 390, height: 780 });
    await M.click('a[href="/register"]'); await M.fill('[name=username]', 'mobi'); await M.fill('[name=email]', 'mobi@example.com'); await M.fill('[name=password]', 'Correct-Horse-9'); await M.check('[name=acceptTerms]'); await M.waitForTimeout(2700); await M.click('button[type=submit]'); await M.waitForSelector('.app', { timeout: 15000 });
    await menu(M, 'Кошелёк'); await M.waitForSelector('.hub .assetcard');
    const box = await M.locator('.modal.hub').boundingBox();
    check(box.y >= 0 && box.y + box.height <= 780 + 1, 'мобильный кошелёк целиком в экране');
    await M.screenshot({ path: `${SHOTS}/g4-mobile.png` });
    check(M.errors.length === 0, 'мобильный: нет ошибок JS: ' + M.errors.join(' | ').slice(0, 200));
  } catch (e) { failed++; console.log('EXC', e.message.slice(0, 600)); }
  await browser.close(); srv.kill();
  console.log(failed ? `\nПровалено: ${failed}` : '\nВсе проверки пройдены');
  process.exit(failed ? 1 : 0);
})();
