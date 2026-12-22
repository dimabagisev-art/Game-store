// Браузерная проверка фоновых push-уведомлений: service worker получает пуш при закрытом сайте, расшифровывает текст
// ключом из IndexedDB на устройстве и показывает «кто пишет» и «что пишет». Реальный push-сервис браузера не нужен:
// пуш доставляется service worker'у напрямую через CDP (ServiceWorker.deliverPushMessage), всё остальное — настоящее.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = 3982, BASE = `http://127.0.0.1:${PORT}`;
const log = (...a) => console.log('•', ...a);
let failed = 0;
const check = (c, m) => { if (c) log('OK  ', m); else { failed++; console.log('FAIL', m); } };

(async () => {
  const srv = spawn('node', ['server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT, SQLITE_PATH: ':memory:', BCRYPT_COST: '4', NODE_ENV: 'development', ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'OwnerPass-12345', ADMIN_USERNAME: 'owner' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const browser = await chromium.launch({ channel: 'chromium' });
  const mk = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 }, locale: 'ru-RU', });
    await ctx.grantPermissions(['notifications'], { origin: BASE });
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    await page.goto(BASE);
    // Разрешение на уведомления для service worker'а выдаём на уровне браузера (Playwright делает это только для страниц)
    const ps = await ctx.newCDPSession(page);
    const { targetInfo } = await ps.send('Target.getTargetInfo');
    const bs = await browser.newBrowserCDPSession();
    await bs.send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'granted', origin: BASE, browserContextId: targetInfo.browserContextId });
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
  try {
    const A = await mk(), B = await mk();
    await register(A, 'alice'); await register(B, 'bobby');
    await A.fill('.sb-head .search input', 'bobby');
    await A.click('.list button.item:has-text("@bobby")', { timeout: 8000 });
    await A.waitForSelector('.composer textarea');
    const SECRET = 'Встретимся в 19:30 у входа';
    await A.fill('.composer textarea', SECRET);
    await A.keyboard.press('Enter');
    await B.waitForSelector('.list .item', { timeout: 8000 });
    await B.waitForTimeout(800);

    // Что пришло бы в пуше: сервер кладёт имя отправителя и зашифрованный конверт этого получателя
    const info = await B.evaluate(async () => {
      const h = { 'X-Requested-With': 'gamevault' };
      const me = (await (await fetch('/api/auth/me', { headers: h })).json()).user;
      const convs = (await (await fetch('/api/conversations', { headers: h })).json()).items || (await (await fetch('/api/conversations', { headers: h })).json()).conversations;
      const conv = convs[0];
      const msgs = (await (await fetch(`/api/conversations/${conv.id}/messages`, { headers: h })).json()).items;
      return { me: me.id, convId: conv.id, msg: msgs[msgs.length - 1] };
    });
    check(!!info.msg?.envelope, 'у получателя есть зашифрованный конверт сообщения');
    const payload = { v: 1, t: 'msg', to: info.me, convId: info.convId, mid: info.msg.mid, seq: info.msg.seq, senderId: info.msg.senderId, name: 'alice', url: `/#/c/${info.convId}`, message: info.msg };

    // Настройки уведомлений на устройстве Боба: показывать текст
    await B.evaluate(async (me) => { const m = await import('/js/push-store.js'); await m.setPushSettings({ showText: true, userId: me, strings: { newMessage: 'Новое сообщение', file: 'Файл' } }); }, info.me);
    const sw = await B.evaluate(async () => { const r = await navigator.serviceWorker.ready; return { scope: r.scope, type: r.active?.scriptURL }; });
    check(/sw\.js$/.test(sw.type || ''), 'service worker зарегистрирован (модульный)');

    // Сайт «закрыт»: у Боба нет открытых окон сайта
    const cdp = await B.context().newCDPSession(B);
    const regs = [];
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => regs.push(...e.registrations));
    cdp.on('ServiceWorker.workerErrorReported', (e) => console.log('SWERR', JSON.stringify(e.errorMessage).slice(0, 300)));
    await cdp.send('ServiceWorker.enable');
    await B.waitForTimeout(500);
    const regId = regs.find((r) => r.scopeURL.startsWith(BASE))?.registrationId;
    check(!!regId, 'нашли регистрацию service worker');
    const deliver = async (data) => { await cdp.send('ServiceWorker.deliverPushMessage', { origin: BASE, registrationId: regId, data: JSON.stringify(data) }); await new Promise((r) => setTimeout(r, 1500)); };
    const shown = async () => { const p = await B.context().newPage(); await p.goto(BASE + '/icon.svg'); const out = await p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration('/'); const n = await r.getNotifications(); return n.map((x) => ({ title: x.title, body: x.body, tag: x.tag, url: x.data?.url })); }); await p.close(); return out; };
    await B.goto('about:blank');

    await deliver(payload);
    let n = await shown();
    check(n.length === 1, 'уведомление показано при закрытом сайте');
    check(n[0]?.title === 'alice', 'видно, кто пишет: «alice»');
    check(n[0]?.body === SECRET, 'видно, что пишет (текст расшифрован на устройстве)');
    check(n[0]?.url === `/#/c/${info.convId}`, 'клик откроет нужный чат');

    // Текст выключен — только «кто пишет»
    const P2 = await B.context().newPage(); await P2.goto(BASE + '/icon.svg');
    await P2.evaluate(async (me) => { const m = await import('/js/push-store.js'); await m.setPushSettings({ showText: false, userId: me, strings: { newMessage: 'Новое сообщение' } }); }, info.me);
    await P2.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration('/'); for (const x of await r.getNotifications()) x.close(); });
    await P2.close();
    await deliver(payload);
    n = await shown();
    check(n.length === 1 && n[0].body === 'Новое сообщение' && n[0].title === 'alice', 'при выключенном показе текста: только «alice — Новое сообщение»');
    check(!JSON.stringify(n).includes(SECRET), 'текст не просочился в уведомление');

    // Пуш без конверта (слишком большое сообщение) — «кто пишет» всё равно виден
    const { message, ...noEnv } = payload;
    await deliver(noEnv);
    n = await shown();
    check(n.some((x) => x.title === 'alice'), 'пуш без конверта: имя отправителя показано');
    check(B.errors.length === 0, 'ошибок на странице нет: ' + B.errors.join(' | '));
  } catch (e) { failed++; console.log('FAIL исключение:', String(e.message).slice(0, 300)); }
  await browser.close(); srv.kill();
  console.log(failed ? `\nПровалено: ${failed}` : '\nВсе проверки push пройдены');
  process.exit(failed ? 1 : 0);
})();
