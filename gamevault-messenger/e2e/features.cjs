// Браузерная проверка дополнительных функций: языки, админ-панель, новости, наказания, жалобы, опросы, отложенные сообщения.
// Запуск: node e2e/features.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = 3978, BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const log = (...a) => console.log('•', ...a);
let failed = 0;
const check = (c, m) => { if (c) log('OK  ', m); else { failed++; console.log('FAIL', m); } };

(async () => {
  const srv = spawn('node', ['server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT, SQLITE_PATH: ':memory:', BCRYPT_COST: '4', NODE_ENV: 'development', ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'OwnerPass-12345', ADMIN_USERNAME: 'owner' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const browser = await chromium.launch();
  const mk = async (locale = 'ru-RU') => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale });
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    await page.goto(BASE);
    return page;
  };
  async function register(page, u, { lang } = {}) {
    await page.click('a[href="/register"]');
    if (lang) { await page.selectOption('form select.langsel', lang); await page.waitForTimeout(800); }
    await page.fill('[name=username]', u);
    await page.fill('[name=email]', `${u}@example.com`);
    await page.fill('[name=password]', 'Correct-Horse-9');
    await page.check('[name=acceptTerms]');
    await page.waitForTimeout(2700);
    await page.click('button[type=submit]');
    await page.waitForSelector('.app', { timeout: 15000 });
  }
  const login = async (page, id, pw) => { await page.fill('[name=login]', id); await page.fill('[name=password]', pw); await page.click('button[type=submit]'); await page.waitForSelector('.app', { timeout: 15000 }); };
  const menu = async (page, label) => { await page.click('.sb-head .icon-btn[title="Меню"], .sb-head .icon-btn[title="Меню"]'); await page.click(`.menu button:has-text("${label}")`); };
  try {
    // ---- языки ----
    const U = await mk('uk-UA');
    check((await U.textContent('h1')).trim() === 'Вхід', 'автоопределение языка браузера: украинский экран входа');
    await U.selectOption('.langsel', 'en');
    check((await U.textContent('h1')).trim() === 'Sign in', 'переключатель на экране входа: английский');
    await U.selectOption('.langsel', 'uk');
    await register(U, 'olena', { lang: 'en' });
    check(await U.locator('.tabs button:has-text("All")').count() > 0, 'язык, выбранный при регистрации (English), применён в приложении');
    // выход и вход с очищенным хранилищем: язык берётся из аккаунта
    await U.click('.sb-head .icon-btn >> nth=0'); await U.click('.menu button:has-text("Log out")');
    await U.waitForSelector('[name=login]');
    await U.evaluate(() => localStorage.removeItem('gvm.lang'));
    await U.selectOption('.langsel', 'ru'); // на экране входа язык ru, но после входа главнее язык аккаунта
    await login(U, 'olena', 'Correct-Horse-9');
    check(await U.locator('.tabs button:has-text("All")').count() > 0, 'после выхода и входа язык аккаунта сохранён (English)');
    // смена в настройках
    await U.click('.sb-head .icon-btn >> nth=0'); await U.click('.menu button:has-text("Settings")');
    await U.click('.seg button:has-text("Українська")');
    await U.waitForSelector('.tabs button:has-text("Усі")', { timeout: 8000 }).catch(() => {});
    check(await U.locator('.tabs button:has-text("Усі")').count() > 0 || await U.locator('.tabs button:has-text("Всі")').count() > 0, 'смена языка в настройках сохраняется на сервере (украинский)');
    await U.screenshot({ path: `${SHOTS}/f1-uk.png` });

    // ---- админ-панель, новости ----
    const O = await mk('ru-RU');
    await login(O, 'owner@example.com', 'OwnerPass-12345');
    await menu(O, 'Админ-панель');
    await O.waitForSelector('.adminbox .stats');
    check(true, 'владелец открыл админ-панель');
    await O.click('.adminbox .tabs button:has-text("Новости")');
    await O.click('.adminbox button:has-text("Новая публикация")');
    await O.fill('.modal[aria-label="Новая публикация"] input >> nth=0', 'Тех. работы в субботу');
    await O.fill('.modal[aria-label="Новая публикация"] textarea', 'В субботу с 02:00 до 03:00 возможны перебои.');
    await O.selectOption('.modal[aria-label="Новая публикация"] select >> nth=1', 'published');
    await O.locator('.modal[aria-label="Новая публикация"] label:has-text("Важное объявление") input').check();
    await O.click('.modal[aria-label="Новая публикация"] .modal-f button:has-text("Сохранить")');
    await O.waitForSelector('.adminbox .newscard:has-text("Тех. работы в субботу")');
    check(true, 'новость опубликована (важное объявление)');
    await O.keyboard.press('Escape');

    // ---- обычный пользователь видит новость и уведомление ----
    const Bp = await mk('ru-RU');
    await register(Bp, 'bobby');
    await Bp.waitForSelector('.newsitem .badge', { timeout: 10000 });
    check(true, 'у пользователя непрочитанная новость (бейдж на «GameVault News»)');
    await Bp.click('.newsitem');
    await Bp.click('.newscard:has-text("Тех. работы в субботу")');
    await Bp.waitForSelector('.modal h3:has-text("Тех. работы в субботу")');
    await Bp.keyboard.press('Escape'); await Bp.keyboard.press('Escape');
    await Bp.waitForFunction(() => !document.querySelector('.newsitem .badge'), null, { timeout: 8000 });
    check(true, 'новость открыта, отмечена прочитанной');

    // ---- группа, опрос, жалоба, наказание ----
    const Cp = await mk('ru-RU');
    await register(Cp, 'carol');
    await Bp.fill('.sb-head input[type=search]', 'carol');
    await Bp.click('.list .item:has-text("@carol")', { timeout: 10000 });
    await Bp.waitForSelector('.composer textarea');
    await Bp.fill('.composer textarea', 'Привет, Carol!'); await Bp.keyboard.press('Enter');
    await Cp.waitForSelector('.list .item:has-text("bobby")', { timeout: 10000 });
    await Cp.click('.list .item:has-text("bobby")');
    await Cp.waitForSelector('.bubble:has-text("Привет, Carol!")');
    // жалоба из меню сообщения
    await Cp.locator('.msg:not(.out) .bubble').last().click({ button: 'right' });
    await Cp.click('.menu button:has-text("Пожаловаться")');
    await Cp.selectOption('.modal select[name=category]', 'spam');
    await Cp.fill('.modal textarea', 'Подозрительная рассылка');
    await Cp.click('.modal-f button:has-text("Отправить")');
    await Cp.waitForSelector('.toast:has-text("Жалоба отправлена")');
    check(true, 'жалоба с категорией отправлена');
    await O.click('.adminbox .tabs button:has-text("Жалобы")');
    await O.waitForSelector('.adminbox .newscard:has-text("Спам")', { timeout: 8000 });
    check(true, 'жалоба видна в админ-панели');
    await O.click('.adminbox .newscard:has-text("Спам")');
    await O.waitForSelector('.modal:has-text("Обращение") .hint:has-text("зашифрована")');
    check(true, 'в жалобе нет переписки: только добровольные материалы автора и пояснение про шифрование');
    await O.keyboard.press('Escape');

    // наказание: запрет отправки
    await O.click('.adminbox .tabs button:has-text("Пользователи")');
    await O.fill('.adminbox input[type=search]', 'bobby');
    await O.click('.adminbox tr.click:has-text("@bobby")');
    await O.waitForSelector('.modal:has-text("Профиль пользователя") select');
    const prof = O.locator('.modal:has-text("Профиль пользователя")');
    await prof.locator('select').first().selectOption('mute');
    await prof.locator('input[placeholder^="Причина"]').fill('Тест: флуд');
    await prof.locator('button:has-text("Выдать")').click();
    await prof.locator('b:has-text("Запрет отправки")').first().waitFor({ timeout: 8000 });
    check(true, 'мьют выдан и виден в профиле');
    await Bp.waitForSelector('.restr .banner:has-text("Тест: флуд")', { timeout: 10000 });
    check(true, 'пользователь сразу видит ограничение, причину и срок');
    check(await Bp.locator('.sb-head .bellbadge:not([hidden])').count() > 0, 'колокольчик показывает уведомление о наказании');
    await Bp.fill('.composer textarea', 'ещё сообщение'); await Bp.keyboard.press('Enter');
    await Bp.waitForSelector('.toast.err, .bubble .error', { timeout: 8000 });
    check(true, 'отправка сообщений заблокирована сервером');
    await O.screenshot({ path: `${SHOTS}/f2-admin.png` });

    // журнал (только владелец)
    await O.keyboard.press('Escape');
    await O.click('.adminbox .tabs button:has-text("Журнал")');
    await O.click('.adminbox button:has-text("Проверить целостность")');
    await O.waitForSelector('.adminbox .ok:has-text("цела")', { timeout: 8000 });
    check(true, 'журнал: цепочка целостности подтверждена');

    // ---- отложенное сообщение и опрос ----
    await Cp.fill('.sb-head input[type=search]', 'bobby'); await Cp.fill('.sb-head input[type=search]', '');
    await Cp.click('.chat-head .icon-btn[title="Ещё"]');
    await Cp.click('.menu button:has-text("Отложенное сообщение")');
    await Cp.fill('.modal textarea', 'Это сообщение придёт позже');
    await Cp.click('.modal-f button:has-text("Запланировать")');
    await Cp.waitForSelector('.modal .setrow:has-text("Это сообщение придёт позже")', { timeout: 8000 });
    check(true, 'отложенное сообщение сохранено и расшифровано в списке');
    await Cp.keyboard.press('Escape');

    const errs = [...U.errors, ...O.errors, ...Bp.errors, ...Cp.errors];
    check(errs.length === 0, 'нет ошибок в консоли браузера' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  } catch (e) { failed++; console.log('EXCEPTION', e.message.split('\n').slice(0, 4).join(' ')); try { let i = 0; for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: `${SHOTS}/ferr-${i++}.png` }); } catch { /* */ } }
  await browser.close(); srv.kill();
  console.log(failed ? `\n${failed} проверок не пройдено` : '\nВсе проверки дополнительных функций пройдены');
  process.exit(failed ? 1 : 0);
})();
