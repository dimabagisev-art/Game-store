// Браузерная проверка GAMEVAULT CALLS 2.0: разрешения, понятные ошибки, обучение, диагностика, микрофон, очистка потоков.
// Запуск: node e2e/calls2.cjs   (нужен Playwright + Chromium; медиа-устройства подменяются тестовыми)
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = 3981, BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const log = (...a) => console.log('•', ...a);
let failed = 0;
const check = (c, m) => { if (c) log('OK  ', m); else { failed++; console.log('FAIL', m); } };

// Скрипт-имитация: перехватывает getUserMedia, запоминает все выданные дорожки (для проверки остановки) и умеет эмулировать ошибки.
const MEDIA_HOOK = `
  window.__tracks = []; window.__gumMode = window.__gumMode || 'real';
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    const mode = window.__gumMode;
    const fail = (name) => { const e = new Error(name); e.name = name; throw e; };
    if (mode === 'denied') fail('NotAllowedError');
    if (mode === 'notfound') fail('NotFoundError');
    if (mode === 'busy') fail('NotReadableError');
    if (mode === 'nocamera' && c && c.video) fail('NotFoundError');
    const s = await real(c);
    s.getTracks().forEach((t) => window.__tracks.push(t));
    return s;
  };
`;

(async () => {
  require('node:fs').mkdirSync(SHOTS, { recursive: true });
  const srv = spawn('node', ['server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT, SQLITE_PATH: ':memory:', BCRYPT_COST: '4', NODE_ENV: 'development', ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'OwnerPass-12345', ADMIN_USERNAME: 'owner' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const mk = async (viewport = { width: 1200, height: 800 }, ua) => {
    const ctx = await browser.newContext({ viewport, locale: 'ru-RU', permissions: ['microphone', 'camera'], ...(ua ? { userAgent: ua } : {}) });
    await ctx.addInitScript(MEDIA_HOOK);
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
  const phase = (page, ph, ms = 15000) => page.waitForSelector(`.call[data-phase="${ph}"]`, { timeout: ms }).then(() => true).catch(() => false);
  const noCall = (page, ms = 6000) => page.waitForSelector('.call', { state: 'detached', timeout: ms }).then(() => true).catch(() => false);
  const modalText = async (page, ms = 5000) => { await page.waitForSelector('.overlay .modal', { timeout: ms }); return page.textContent('.overlay .modal'); };
  const closeAll = async (page) => { for (let i = 0; i < 4 && (await page.$('.overlay')); i++) await page.keyboard.press('Escape'); };
  const liveTracks = (page) => page.evaluate(() => window.__tracks.filter((t) => t.readyState === 'live').length);
  const TECH = /MIC_PERMISSION_DENIED|CAMERA_PERMISSION_DENIED|DEVICE_NOT_FOUND|DEVICE_BUSY|NETWORK_ERROR|SIGNALING_ERROR|ICE_CONNECTION_FAILED|CALL_TIMEOUT|CALL_REJECTED|NotAllowedError|NotFoundError/;
  const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  try {
    const A = await mk(), B = await mk();
    await register(A, 'alice'); await register(B, 'bobby');
    await openDm(A, 'bobby'); await openDm(B, 'alice');

    // ---- 1. запрещён микрофон: понятное окно, а не «Ошибка звонка»
    await A.evaluate(() => { window.__gumMode = 'denied'; localStorage.setItem('gvm.callHelpSeen', '1'); });
    await callBtn(A);
    let txt = await modalText(A);
    check(txt.includes('Не удалось начать звонок. GameVault Messenger не получил разрешение на использование микрофона'), 'запрет микрофона: понятное сообщение');
    check(!TECH.test(txt), 'технические коды не показываются пользователю');
    check(txt.includes('Как разрешить доступ'), 'есть кнопка «Как разрешить доступ»');
    check(await noCall(A, 3000), 'экран звонка закрыт после ошибки');
    check(await liveTracks(A) === 0, 'после ошибки включённых дорожек нет');
    check(await B.$('.call') === null, 'собеседнику не звонят: вызов не отправлялся');
    await A.screenshot({ path: `${SHOTS}/d1-denied.png` });

    // ---- 2. обучение: 4 шага, платформы, определение браузера, пропуск
    await A.click('.overlay .modal-f button:has-text("Как разрешить доступ")');
    await A.waitForSelector('.chs');
    txt = await A.textContent('.chs');
    check(/Определено: Chrome/.test(txt) || /Определено:/.test(txt), 'браузер определён: ' + (/Определено: ([^,]+)/.exec(txt) || [])[1]);
    check(txt.includes('Нажмите «Разрешить»'), 'шаг 1: «Разрешить»');
    for (let i = 0; i < 3; i++) await A.click('.chs button:has-text("Дальше")');
    check((await A.textContent('.chs')).includes('Проверить ещё раз'), 'шаг 4: «Проверить ещё раз»');
    for (const p of ['Android', 'iPhone', 'Компьютер']) {
      await A.click(`.chs .tabs button:has-text("${p}")`);
      check((await A.textContent('.chs .chs-card')).length > 30, `инструкция для платформы «${p}»`);
    }
    await A.click('.chs .tabs button:has-text("iPhone")');
    await A.click('.chs button:has-text("Назад")');
    check(/Настройки iPhone|аА/.test(await A.textContent('.chs .chs-card')), 'iPhone: инструкция для iOS');
    check(await noOverflow(A), 'окно обучения не ломает ширину страницы');
    await A.screenshot({ path: `${SHOTS}/d2-tutorial.png` });
    // «Проверить ещё раз» при запрете сообщает, что не получилось (и не включает микрофон)
    await A.click('.chs button:has-text("Проверить ещё раз")');
    await A.waitForSelector('.chs-res.bad', { timeout: 5000 });
    check(true, '«Проверить ещё раз»: запрет по-прежнему — понятное сообщение');
    await A.click('.overlay .modal-f button:has-text("Пропустить обучение")');
    check(await A.$('.chs') === null, 'обучение можно пропустить');

    // ---- 3. нет устройства / устройство занято / камера недоступна
    await A.evaluate(() => { window.__gumMode = 'notfound'; });
    await callBtn(A);
    check((await A.waitForSelector('#toasts .toast:has-text("Микрофон не найден")', { timeout: 5000 }).then(() => true).catch(() => false)), 'нет микрофона: «Микрофон не найден…»');
    await closeAll(A);
    await A.waitForTimeout(1000);
    await A.evaluate(() => { window.__gumMode = 'busy'; });
    await callBtn(A);
    check((await A.waitForSelector('#toasts .toast:has-text("используется другим приложением")', { timeout: 5000 }).then(() => true).catch(() => false)), 'занятый микрофон: «используется другим приложением»');
    await A.waitForTimeout(1000);

    // ---- 4. видеозвонок без камеры продолжается как аудио
    await A.evaluate(() => { window.__gumMode = 'nocamera'; });
    await A.click('.chat-head .icon-btn[title="Видеозвонок"]');
    check((await A.waitForSelector('#toasts .toast:has-text("Звонок будет без видео")', { timeout: 6000 }).then(() => true).catch(() => false)), 'уведомление «Звонок будет без видео»');
    check(await phase(B, 'incoming', 8000), 'видеозвонок без камеры всё равно звонит собеседнику');
    await B.click('.call .acc');
    const okNv = await phase(A, 'active', 20000) && await phase(B, 'active', 20000);
    if (!okNv) console.log('  DBG A:', await A.evaluate(() => document.querySelector('.call')?.dataset.phase + ' | ' + document.querySelector('.call .cstatus')?.textContent), 'TOASTS:', await A.evaluate(() => document.querySelector('#toasts')?.textContent), 'B:', await B.evaluate(() => document.querySelector('.call')?.dataset.phase + ' | ' + document.querySelector('.call .cstatus')?.textContent), A.errors.slice(-3), B.errors.slice(-3));
    check(okNv, 'звонок без видео соединился');
    await A.evaluate(() => { window.__gumMode = 'real'; });
    await A.click('.call .end');
    check(await noCall(A) && await noCall(B), 'звонок завершён у обоих');

    // ---- 5. обычный звонок: таймер, отключение микрофона, индикатор, остановка потоков, возврат в чат
    await A.waitForTimeout(800);
    await callBtn(A);
    check(await phase(B, 'incoming', 8000), 'B: входящий');
    await B.click('.call .acc');
    check(await phase(A, 'active') && await phase(B, 'active'), 'A и B разговаривают');
    check(await liveTracks(A) > 0, 'во время звонка микрофон включён');
    await A.waitForTimeout(1500);
    check(/\d+:\d\d/.test(await A.textContent('.call .cstatus')), 'таймер разговора');
    check(await A.$('.call .clvl') !== null, 'есть индикатор уровня микрофона');
    await A.click('.call .ctl button[title="Выключить микрофон"]');
    await A.waitForSelector('.call .cmic:not([hidden])', { timeout: 3000 });
    check((await A.textContent('.call .cmic')).includes('Микрофон выключен'), 'индикатор: «Микрофон выключен»');
    check(await A.evaluate(() => window.__tracks.filter((t) => t.kind === 'audio' && t.readyState === 'live').every((t) => t.enabled === false)), 'аудиодорожка действительно отключена');
    await A.click('.call .ctl button[title="Включить микрофон"]');
    check(await A.$eval('.call .cmic', (e) => e.hidden), 'после включения индикатор скрыт');
    await A.screenshot({ path: `${SHOTS}/d5-active.png` });
    await A.click('.call .end');
    check(await noCall(A) && await noCall(B), 'завершение у обоих');
    await A.waitForTimeout(600);
    check(await liveTracks(A) === 0 && await liveTracks(B) === 0, 'все медиапотоки остановлены после завершения');
    check(/#\/c\//.test(await A.evaluate(() => location.hash)) || await A.$('.chat-head') !== null, 'возврат в чат после звонка');
    await A.waitForSelector('.callrow', { timeout: 8000 });
    check(/звонок/i.test(await A.textContent('.callrow')), 'запись звонка в истории чата');

    // ---- 6. микрофон не включается без действия пользователя
    await A.evaluate(() => { window.__tracks.length = 0; });
    await A.reload(); await A.waitForSelector('.app');
    await A.waitForTimeout(1500);
    check(await A.evaluate(() => window.__tracks.length) === 0, 'после загрузки сайта микрофон не запрашивается без действия');

    // ---- 7. отказ вызываемого: звонящий видит понятную причину
    await openDm(A, 'bobby');
    await B.evaluate(() => { window.__gumMode = 'denied'; });
    await callBtn(A);
    check(await phase(B, 'incoming', 8000), 'B: входящий (микрофон у B запрещён)');
    await B.click('.call .acc');
    txt = await modalText(B);
    check(txt.includes('не получил разрешение на использование микрофона'), 'B: понятная причина, что микрофон запрещён');
    check(await A.waitForSelector('#toasts .toast:has-text("не получилось включить микрофон")', { timeout: 6000 }).then(() => true).catch(() => false), 'A: «У собеседника не получилось включить микрофон»');
    await closeAll(B);

    // ---- 8. телефон: окно обучения без горизонтальной прокрутки
    const M = await mk({ width: 375, height: 700 }, 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36');
    await register(M, 'mobby'); await openDm(M, 'alice').catch(() => {});
    await M.evaluate(() => { window.__gumMode = 'denied'; localStorage.setItem('gvm.callHelpSeen', '1'); });
    await M.fill('.sb-head .search input', 'alice').catch(() => {});
    await M.click('.list button.item:has-text("@alice")').catch(() => {});
    await M.waitForSelector('.chat-head', { timeout: 5000 }).catch(() => {});
    await M.evaluate(() => { document.querySelector('.chat-head .icon-btn[title="Аудиозвонок"]')?.click(); });
    await M.waitForSelector('.overlay .modal', { timeout: 5000 }).catch(() => {});
    await M.click('.overlay .modal-f button:has-text("Как разрешить доступ")').catch(() => {});
    await M.waitForSelector('.chs', { timeout: 3000 }).catch(() => {});
    check((await M.textContent('.chs').catch(() => '')).includes('Android'), 'телефон: определён Android');
    check(await noOverflow(M), 'телефон: нет горизонтальной прокрутки');
    await M.screenshot({ path: `${SHOTS}/d8-mobile-tutorial.png` });

    const errs = [...A.errors, ...B.errors, ...M.errors].filter((e) => !/NotAllowedError|NotFoundError|NotReadableError/.test(e));
    check(errs.length === 0, 'нет ошибок JS в консоли' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  } catch (e) { failed++; console.log('FAIL исключение:', e.message.split('\n').slice(0, 3).join(' | ')); }
  await browser.close(); srv.kill();
  console.log(failed ? `\nПровалено: ${failed}` : '\nВсе проверки пройдены');
  process.exit(failed ? 1 : 0);
})();
