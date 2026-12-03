// Автотесты API. Запуск: npm test
// Тесты прогоняются на SQLite, а при установленном @electric-sql/pglite — ещё и на PostgreSQL (WASM),
// чтобы проверить, что SQL одинаково работает в обеих базах.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { seed } from '../server/seed.js';
import { createApp } from '../server/app.js';

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, path, body, headers = {}) {
    const h = { 'X-Requested-With': 'gamevault', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(this.base + path, {
      method,
      headers: h,
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
      redirect: 'manual',
    });
    const setCookies = res.headers.getSetCookie();
    for (const sc of setCookies) {
      const [pair] = sc.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(sc)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* не JSON */ }
    return { status: res.status, json, text, headers: res.headers, setCookies };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}) { return this.req('POST', p, b); }
  put(p, b = {}) { return this.req('PUT', p, b); }
  del(p) { return this.req('DELETE', p); }
}

const PASS = 'Correct-Horse-9';
let counter = 0;
const uniq = (p) => `${p}${Date.now().toString(36).slice(-4)}${counter++}`;

async function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
}

async function formToken(c) {
  return (await c.get('/api/auth/form-token')).json.token;
}

async function register(c, over = {}) {
  const name = over.username ?? uniq('user');
  const ft = over.ft ?? (await formToken(c));
  const r = await c.post('/api/auth/register', {
    username: name, email: `${name}@example.com`, password: PASS, homepage_url: '', ft, ...over,
  });
  return { r, name };
}

async function registerPublisher(c, over = {}) {
  const name = over.username ?? uniq('pub');
  const ft = await formToken(c);
  const r = await c.post('/api/auth/register-publisher', {
    username: name, email: `${name}@example.com`, password: PASS, homepage_url: '', ft,
    outletName: `Издание ${name}`, website: 'https://example-news.com', description: 'Независимое издание об играх и индустрии.', agree: true, ...over,
  });
  return { r, name };
}

const NEWS_BODY = 'Это достаточно длинный текст новости для проверки. '.repeat(5);
const newsPayload = (over = {}) => ({
  title: `Новость ${uniq('n')}`, summary: 'Краткое описание новости для проверки валидации.', body: NEWS_BODY, status: 'published', ...over,
});

const gamePayload = (over = {}) => ({
  title: `Игра ${uniq('g')}`, developer: 'Тест Студия', publisherName: 'Тест Издатель', releaseDate: '2026-01-15',
  shortDesc: 'Короткое описание тестовой игры.', description: 'Подробное описание тестовой игры, достаточно длинное для валидации.',
  genres: ['action'], platforms: { windows: true, mac: false, linux: false },
  links: [{ store: 'steam', url: 'https://store.steampowered.com/app/1/test/' }],
  sysreq: { min: { os: 'Windows 10' }, rec: {} }, safetyStatus: 'verified', ...over,
});

const backends = ['sqlite'];
try {
  await import('@electric-sql/pglite');
  backends.push('postgres (pglite)');
} catch { /* pglite не установлен — пропускаем */ }

for (const backend of backends) {
  describe(`API [${backend}]`, () => {
    let ctx, anon, admin;

    before(async () => {
      const cfg = loadConfig({
        sqlitePath: ':memory:', seedDemo: true, adminEmail: 'boss@example.com', adminPassword: 'Sup3r-secret-pass',
        secret: 'test-secret-123456789012345678', bot: { formTokenMinAgeMs: 0, formTokenMaxAgeMs: 3600_000 },
        limits: { api: { windowMs: 60_000, limit: 100000 }, login: { windowMs: 60_000, limit: 100000 }, register: { windowMs: 60_000, limit: 100000 }, write: { windowMs: 60_000, limit: 100000 } },
      });
      if (backend.startsWith('postgres')) {
        const { PGlite } = await import('@electric-sql/pglite');
        cfg.pgliteInstance = new PGlite();
      }
      const db = await openDb(cfg);
      await seed(db, cfg);
      const app = await createApp({ db, cfg });
      const server = await listen(app);
      ctx = { cfg, db, app, server, base: `http://127.0.0.1:${server.address().port}` };
      anon = new Client(ctx.base);
      admin = new Client(ctx.base);
      const r = await admin.post('/api/auth/login', { login: 'boss@example.com', password: 'Sup3r-secret-pass' });
      assert.equal(r.status, 200, 'вход администратора из переменных окружения');
      assert.equal(r.json.user.role, 'admin');
    });

    after(async () => {
      ctx.server.close();
      await ctx.db.close();
    });

    test('главная: демо-данные, фасеты, healthz', async () => {
      const h = await anon.get('/api/home');
      assert.equal(h.status, 200);
      assert.equal(h.json.newGames.length, 8);
      assert.ok(h.json.news.length >= 3);
      assert.equal(h.json.stats.games, 8);
      const f = await anon.get('/api/facets');
      assert.ok(f.json.genres.find((g) => g.slug === 'rpg'));
      assert.ok(f.json.years.includes(2026));
      assert.equal((await anon.get('/healthz')).status, 200);
    });

    test('заголовки безопасности и CSP', async () => {
      const r = await anon.get('/');
      assert.equal(r.status, 200);
      assert.ok(!r.headers.get('x-powered-by'));
      const csp = r.headers.get('content-security-policy');
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /script-src 'self'(?!.*unsafe)/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(!r.text.includes('<!--SEO-->'), 'плейсхолдер SEO должен быть заменён');
      assert.match(r.text, /<title>GameVault/);
    });

    test('CSRF: без заголовка и с чужим Origin запрос отклоняется', async () => {
      const a = await fetch(ctx.base + '/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(a.status, 403);
      const b = await anon.req('POST', '/api/auth/logout', {}, { Origin: 'https://evil.example' });
      assert.equal(b.status, 403);
      const c = await anon.req('POST', '/api/auth/logout', {}, { Origin: ctx.base });
      assert.equal(c.status, 200);
    });

    test('регистрация: валидация полей', async () => {
      const c = new Client(ctx.base);
      const cases = [
        [{ email: 'not-an-email' }, 'email'],
        [{ email: 'x@mailinator.com' }, 'email'],
        [{ password: '123' }, 'password'],
        [{ password: 'password123' }, 'password'],
        [{ password: '12345678' }, 'password'],
        [{ username: 'Админ' }, 'username'],
        [{ username: 'ab' }, 'username'],
        [{ username: 'Admin' }, 'username'],
        [{ username: 'a b c d' }, 'username'],
      ];
      for (const [over, field] of cases) {
        const { r } = await register(c, over);
        assert.equal(r.status, 400, JSON.stringify(over));
        assert.equal(r.json.field, field, JSON.stringify(over));
      }
    });

    test('анти-бот: honeypot, отсутствующий, поддельный и слишком «быстрый» токен', async () => {
      const c = new Client(ctx.base);
      assert.equal((await register(c, { homepage_url: 'http://spam.example' })).r.status, 400);
      const noToken = await c.post('/api/auth/register', { username: uniq('nt'), email: 'nt@example.com', password: PASS, homepage_url: '' });
      assert.equal(noToken.status, 400, 'без токена формы');
      assert.equal((await register(new Client(ctx.base), { ft: 'abc.def' })).r.status, 400);
      const good = await formToken(c);
      const tampered = good.replace(/^(\d+)/, (m) => String(Number(m) - 10_000_000));
      assert.equal((await register(new Client(ctx.base), { ft: tampered })).r.status, 400);
      // сервер с большим минимальным временем заполнения
      const strict = await createApp({ db: ctx.db, cfg: { ...ctx.cfg, bot: { formTokenMinAgeMs: 60_000, formTokenMaxAgeMs: 3600_000 } } });
      const srv = await listen(strict);
      try {
        const sc = new Client(`http://127.0.0.1:${srv.address().port}`);
        const { r } = await register(sc);
        assert.equal(r.status, 400, 'форма отправлена мгновенно');
        assert.match(r.json.error, /проверку/);
      } finally { srv.close(); }
    });

    test('регистрация, сессия, cookie-флаги, дубликаты', async () => {
      const c = new Client(ctx.base);
      const { r, name } = await register(c);
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(r.json.user.role, 'user');
      assert.equal(r.json.user.username, name);
      const cookie = r.setCookies.find((x) => x.startsWith('gv='));
      assert.match(cookie, /HttpOnly/i);
      assert.match(cookie, /SameSite=Lax/i);
      assert.equal((await c.get('/api/auth/me')).json.user.username, name);
      // дубликаты регистронезависимы
      const dupMail = await register(new Client(ctx.base), { username: uniq('other'), email: `${name.toUpperCase()}@example.com` });
      assert.equal(dupMail.r.status, 409);
      assert.equal(dupMail.r.json.field, 'email');
      const dupName = await register(new Client(ctx.base), { username: name.toUpperCase() });
      assert.equal(dupName.r.status, 409);
      assert.equal(dupName.r.json.field, 'username');
      // пароль не утекает в ответах
      assert.ok(!r.text.includes('password'));
    });

    test('вход, выход, одинаковая ошибка для неизвестного логина', async () => {
      const { name } = await register(new Client(ctx.base));
      const c = new Client(ctx.base);
      const bad1 = await c.post('/api/auth/login', { login: name, password: 'Wrong-pass-1' });
      const bad2 = await c.post('/api/auth/login', { login: 'nobody_here', password: 'Wrong-pass-1' });
      assert.equal(bad1.status, 401);
      assert.equal(bad2.status, 401);
      assert.equal(bad1.json.error, bad2.json.error);
      const ok = await c.post('/api/auth/login', { login: `${name}@EXAMPLE.com`, password: PASS });
      assert.equal(ok.status, 200);
      assert.equal((await c.get('/api/auth/me')).json.user.username, name);
      await c.post('/api/auth/logout');
      assert.equal((await c.get('/api/auth/me')).json.user, null);
    });

    test('блокировка подбора пароля после 5 неудач', async () => {
      const { name } = await register(new Client(ctx.base));
      const c = new Client(ctx.base);
      for (let i = 0; i < 5; i++) assert.equal((await c.post('/api/auth/login', { login: name, password: 'bad-pass-' + i })).status, 401);
      const locked = await c.post('/api/auth/login', { login: name, password: PASS });
      assert.equal(locked.status, 429, 'даже верный пароль не принимается во время блокировки');
    });

    test('смена пароля: проверка текущего, завершение остальных сессий', async () => {
      const { name } = await register(new Client(ctx.base));
      const a = new Client(ctx.base);
      const b = new Client(ctx.base);
      await a.post('/api/auth/login', { login: name, password: PASS });
      await b.post('/api/auth/login', { login: name, password: PASS });
      assert.equal((await a.post('/api/auth/change-password', { currentPassword: 'nope', newPassword: 'Brand-New-Pass-7' })).status, 400);
      assert.equal((await a.post('/api/auth/change-password', { currentPassword: PASS, newPassword: '1234' })).status, 400);
      assert.equal((await a.post('/api/auth/change-password', { currentPassword: PASS, newPassword: 'Brand-New-Pass-7' })).status, 200);
      assert.ok((await a.get('/api/auth/me')).json.user, 'текущая сессия сохранилась');
      assert.equal((await b.get('/api/auth/me')).json.user, null, 'другая сессия завершена');
      const fresh = new Client(ctx.base);
      assert.equal((await fresh.post('/api/auth/login', { login: name, password: PASS })).status, 401);
      assert.equal((await fresh.post('/api/auth/login', { login: name, password: 'Brand-New-Pass-7' })).status, 200);
    });

    test('каталог: поиск без учёта регистра (кириллица), несколько слов, спецсимволы', async () => {
      const q = async (s) => (await anon.get('/api/games?q=' + encodeURIComponent(s))).json;
      assert.equal((await q('лунный')).total, 1);
      assert.equal((await q('ЛУННЫЙ САДОВНИК')).total, 1);
      assert.equal((await q('садовник лунный')).total, 1, 'порядок слов не важен');
      assert.equal((await q('ashen')).total, 1);
      assert.equal((await q('tidebreak')).total, 2, 'по разработчику');
      assert.equal((await q("' OR 1=1 --")).total, 0);
      assert.equal((await q('%')).total, 0, 'символ % экранируется');
      assert.equal((await q('_')).total, 0, 'символ _ экранируется');
      assert.equal((await q('\\')).total, 0);
      assert.equal((await q('несуществующее')).total, 0);
    });

    test('каталог: фильтры, сортировки, пагинация', async () => {
      const g = async (s) => (await anon.get('/api/games?' + s)).json;
      assert.equal((await g('genre=horror')).total, 1);
      assert.equal((await g('genre=horror,racing')).total, 2);
      assert.equal((await g('platform=mac')).items.every((x) => x.platforms.mac), true);
      assert.ok((await g('platform=linux')).total >= 3);
      assert.ok((await g('store=gog')).total >= 2);
      assert.equal((await g('safe=1')).items.every((x) => x.safety === 'verified'), true);
      assert.equal((await g('year=2024')).total, 2);
      assert.equal((await g('year=abc')).total, 8, 'некорректный год игнорируется');
      const byTitle = (await g('sort=title&limit=48')).items.map((x) => x.title.toLowerCase());
      assert.deepEqual(byTitle, [...byTitle].sort(), 'сортировка по названию');
      const byNew = (await g('sort=new&limit=48')).items.map((x) => x.releaseDate);
      assert.deepEqual(byNew, [...byNew].sort().reverse(), 'сначала новые');
      assert.equal((await g('sort=;DROP TABLE games')).total, 8, 'неизвестная сортировка безопасна');
      const p1 = await g('limit=3&page=1');
      const p3 = await g('limit=3&page=3');
      assert.equal(p1.pages, 3);
      assert.equal(p1.items.length, 3);
      assert.equal(p3.items.length, 2);
      assert.equal((await g('limit=999')).items.length, 8, 'лимит ограничен');
      assert.equal((await g('page=-5')).page, 1);
      assert.equal((await g('rating=5')).total, 0, 'нет игр с оценкой 5 без отзывов');
    });

    test('страница игры: детали, 404, метаданные для поисковиков', async () => {
      const list = (await anon.get('/api/games?q=ashen')).json.items[0];
      const d = await anon.get('/api/games/' + list.slug);
      assert.equal(d.status, 200);
      assert.equal(d.json.title, 'Ashen Meridian');
      assert.ok(d.json.links.length >= 2 && d.json.links[0].label);
      assert.ok(d.json.sysreq.min.os);
      assert.equal(d.json.rating.count, 0);
      assert.equal(d.json.rating.average, null);
      assert.ok(d.json.similar.length > 0);
      assert.equal((await anon.get('/api/games/net-takoy-igry')).status, 404);
      const page = await anon.get('/games/' + list.slug);
      assert.equal(page.status, 200);
      assert.match(page.text, /<title>Ashen Meridian/);
      assert.match(page.text, /property="og:title"/);
      const missing = await anon.get('/games/net-takoy-igry');
      assert.equal(missing.status, 404);
      assert.match(missing.text, /noindex/);
    });

    test('отзывы: права, валидация, один отзыв на игру, рейтинг, удаление', async () => {
      const slug = (await anon.get('/api/games?q=pixel')).json.items[0].slug;
      assert.equal((await anon.post(`/api/games/${slug}/reviews`, { rating: 5, body: 'Отличная игра, рекомендую всем!' })).status, 401);
      const u1 = new Client(ctx.base);
      const u2 = new Client(ctx.base);
      await register(u1);
      await register(u2);
      const rv = (c, b) => c.post(`/api/games/${slug}/reviews`, b);
      assert.equal((await rv(u1, { rating: 0, body: 'Нормальный текст отзыва' })).status, 400);
      assert.equal((await rv(u1, { rating: 6, body: 'Нормальный текст отзыва' })).status, 400);
      assert.equal((await rv(u1, { rating: 4.5, body: 'Нормальный текст отзыва' })).status, 400);
      assert.equal((await rv(u1, { rating: 5, body: 'коротко' })).status, 400);
      assert.equal((await rv(u1, { rating: 5, body: 'Заходи на http://spam.example и бери бонусы' })).status, 400);
      assert.equal((await rv(u1, { rating: 5, body: 'Пиши мне в телеграм @spammer_bot за промокодом' })).status, 400);
      assert.equal((await rv(u1, { rating: 5, body: 'Очень уютная игра, затянула на выходные.' })).status, 201);
      assert.equal((await rv(u1, { rating: 3, body: 'После обновления стало чуть хуже, но всё ещё хорошо.' })).status, 201, 'повторная отправка обновляет отзыв');
      assert.equal((await rv(u2, { rating: 4, body: 'Хорошая таверна, но хотелось больше рецептов.' })).status, 201);
      const d = (await u1.get('/api/games/' + slug)).json;
      assert.equal(d.rating.count, 2);
      assert.equal(d.rating.average, 3.5);
      assert.equal(d.rating.distribution[3], 1);
      assert.equal(d.myReview.rating, 3);
      const list = (await u1.get(`/api/games/${slug}/reviews`)).json;
      assert.equal(list.total, 2);
      assert.equal(list.items.filter((x) => x.mine).length, 1);
      assert.ok(list.items.find((x) => x.mine).edited);
      const theirs = list.items.find((x) => !x.mine);
      assert.equal((await u1.del('/api/reviews/' + theirs.id)).status, 403);
      assert.equal((await anon.del('/api/reviews/' + theirs.id)).status, 401);
      assert.equal((await u2.del('/api/reviews/' + theirs.id)).status, 200);
      const mine = list.items.find((x) => x.mine);
      assert.equal((await admin.del('/api/reviews/' + mine.id)).status, 200, 'администратор может удалить любой отзыв');
      assert.equal((await anon.get('/api/games/' + slug)).json.rating.count, 0);
    });

    test('сортировка по рейтингу и фильтр по минимальной оценке', async () => {
      const slugs = (await anon.get('/api/games?sort=added&limit=48')).json.items.map((x) => x.slug);
      const u1 = new Client(ctx.base);
      await register(u1);
      await u1.post(`/api/games/${slugs[0]}/reviews`, { rating: 2, body: 'Не моё, но технически сделано неплохо.' });
      await u1.post(`/api/games/${slugs[1]}/reviews`, { rating: 5, body: 'Шедевр! Лучшая игра, в которую я играл в этом году.' });
      const top = (await anon.get('/api/games?sort=rating&limit=48')).json.items;
      assert.equal(top[0].slug, slugs[1]);
      assert.equal(top[1].slug, slugs[0]);
      assert.equal(top.length, 8, 'игры без отзывов остаются в конце списка');
      const filtered = (await anon.get('/api/games?rating=4')).json;
      assert.equal(filtered.total, 1);
      assert.equal((await anon.get('/api/home')).json.topGames[0].slug, slugs[1]);
    });

    test('СМИ: регистрация → заявка → одобрение → публикации → отзыв допуска', async () => {
      const pub = new Client(ctx.base);
      const { r } = await registerPublisher(pub);
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(r.json.user.role, 'publisher');
      assert.equal(r.json.user.publisher.status, 'pending');
      // до одобрения публиковать нельзя
      assert.equal((await pub.post('/api/publisher/news', newsPayload())).status, 403);
      // валидация заявки
      assert.equal((await registerPublisher(new Client(ctx.base), { website: 'http://insecure.example.com' })).r.status, 400);
      assert.equal((await registerPublisher(new Client(ctx.base), { website: 'javascript:alert(1)' })).r.status, 400);
      assert.equal((await registerPublisher(new Client(ctx.base), { agree: false })).r.status, 400);
      assert.equal((await registerPublisher(new Client(ctx.base), { description: 'коротко' })).r.status, 400);
      // обычный игрок не может ни публиковать, ни модерировать
      const user = new Client(ctx.base);
      await register(user);
      assert.equal((await user.post('/api/publisher/news', newsPayload())).status, 403);
      assert.equal((await user.get('/api/admin/stats')).status, 403);
      assert.equal((await anon.get('/api/admin/stats')).status, 401);
      assert.equal((await pub.get('/api/admin/publishers')).status, 403);
      // администратор видит заявку и одобряет
      const pend = (await admin.get('/api/admin/publishers?status=pending')).json.items;
      const mine = pend.find((p) => p.username === r.json.user.username);
      assert.ok(mine, 'заявка видна администратору');
      assert.equal((await admin.post(`/api/admin/publishers/${mine.id}/reject`, {})).status, 400, 'для отказа нужна причина');
      assert.equal((await admin.post(`/api/admin/publishers/${mine.id}/approve`)).status, 200);
      assert.equal((await pub.get('/api/auth/me')).json.user.publisher.status, 'approved');
      // черновик не виден публично, публикация — видна
      const draft = await pub.post('/api/publisher/news', newsPayload({ title: 'Черновик особого рода', status: 'draft' }));
      assert.equal(draft.status, 201);
      assert.equal((await anon.get('/api/news?q=' + encodeURIComponent('особого рода'))).json.total, 0);
      assert.equal((await anon.get('/api/news/' + draft.json.slug)).status, 404);
      const gameSlug = (await anon.get('/api/games?q=starlit')).json.items[0].slug;
      const upd = await pub.put('/api/publisher/news/' + draft.json.id, newsPayload({ title: 'Черновик особого рода', status: 'published', gameSlug }));
      assert.equal(upd.status, 200);
      const pubList = (await anon.get('/api/news?q=' + encodeURIComponent('Особого РОДА'))).json;
      assert.equal(pubList.total, 1);
      assert.equal(pubList.items[0].game.slug, gameSlug);
      assert.ok(pubList.items[0].outlet.name.startsWith('Издание'));
      const art = (await anon.get('/api/news/' + draft.json.slug)).json;
      assert.ok(art.body.length > 100);
      assert.ok(art.more.length > 0);
      assert.equal((await anon.get('/api/games/' + gameSlug)).json.news.length, 1, 'новость отображается на странице игры');
      // другое издание не может редактировать чужое
      const pub2 = new Client(ctx.base);
      const { r: r2 } = await registerPublisher(pub2);
      const p2 = (await admin.get('/api/admin/publishers?status=pending')).json.items.find((p) => p.username === r2.json.user.username);
      await admin.post(`/api/admin/publishers/${p2.id}/approve`);
      assert.equal((await pub2.put('/api/publisher/news/' + draft.json.id, newsPayload())).status, 403);
      assert.equal((await pub2.del('/api/publisher/news/' + draft.json.id)).status, 403);
      assert.equal((await pub2.get('/api/publisher/news/' + draft.json.id)).status, 403);
      assert.equal((await pub2.get('/api/publisher/news')).json.items.length, 0);
      // отзыв допуска скрывает все публикации издания
      assert.equal((await admin.post(`/api/admin/publishers/${mine.id}/reject`, { reason: 'Нарушение правил площадки' })).status, 200);
      assert.equal((await anon.get('/api/news?q=' + encodeURIComponent('особого рода'))).json.total, 0);
      assert.equal((await anon.get('/api/news/' + draft.json.slug)).status, 404);
      assert.equal((await pub.post('/api/publisher/news', newsPayload())).status, 403);
      assert.match((await pub.get('/api/auth/me')).json.user.publisher.rejectReason, /Нарушение/);
    });

    test('новости: валидация и права на удаление', async () => {
      const bad = async (over) => (await admin.post('/api/publisher/news', newsPayload(over))).status;
      assert.equal(await bad({ title: 'abc' }), 400);
      assert.equal(await bad({ body: 'слишком коротко' }), 400);
      assert.equal(await bad({ body: 'я'.repeat(20001) }), 400);
      assert.equal(await bad({ coverUrl: 'http://x.example.com/a.png' }), 400);
      assert.equal(await bad({ sourceUrl: 'ftp://x.example.com' }), 400);
      assert.equal(await bad({ gameSlug: 'ne-sushestvuet' }), 400);
      assert.equal(await bad({ status: 'hacked' }), 400);
      const ok = await admin.post('/api/publisher/news', newsPayload({ title: 'Редакционная заметка', sourceUrl: 'https://example.com/source' }));
      assert.equal(ok.status, 201);
      const a = (await anon.get('/api/news/' + ok.json.slug)).json;
      assert.equal(a.outlet.name, 'Редакция GameVault');
      assert.equal(a.sourceUrl, 'https://example.com/source');
      assert.equal((await admin.del('/api/publisher/news/' + ok.json.id)).status, 200);
      assert.equal((await anon.get('/api/news/' + ok.json.slug)).status, 404);
      const huge = await admin.req('POST', '/api/publisher/news', JSON.stringify({ body: 'x'.repeat(400_000) }));
      assert.equal(huge.status, 413);
    });

    test('админка: игры — валидация, CRUD, белый список магазинов', async () => {
      const post = (over) => admin.post('/api/admin/games', gamePayload(over));
      assert.equal((await post({ links: [{ store: 'steam', url: 'https://evil.example.com/steam' }] })).status, 400, 'домен не соответствует магазину');
      assert.equal((await post({ links: [{ store: 'steam', url: 'http://store.steampowered.com/app/1' }] })).status, 400);
      assert.equal((await post({ links: [{ store: 'steam', url: 'https://store.steampowered.com.evil.com/app/1' }] })).status, 400);
      assert.equal((await post({ links: [{ store: 'steam', url: 'https://user:pw@store.steampowered.com/' }] })).status, 400);
      assert.equal((await post({ links: [{ store: 'itch', url: 'https://somedev.itch.io/game' }] })).status, 201, 'поддомены itch.io разрешены');
      assert.equal((await post({ links: [{ store: 'itch', url: 'https://itch.io.evil.com/game' }] })).status, 400);
      assert.equal((await post({ links: [{ store: 'bogus', url: 'https://example.com' }] })).status, 400);
      assert.equal((await post({ coverUrl: 'javascript:alert(1)' })).status, 400);
      assert.equal((await post({ coverUrl: 'http://example.com/a.png' })).status, 400);
      assert.equal((await post({ screenshots: ['https://ok.example.com/1.png', 'data:text/html,x'] })).status, 400);
      assert.equal((await post({ genres: [] })).status, 400);
      assert.equal((await post({ genres: ['nonexistent'] })).status, 400);
      assert.equal((await post({ platforms: { windows: false, mac: false, linux: false } })).status, 400);
      assert.equal((await post({ releaseDate: '2026-02-30' })).status, 400);
      assert.equal((await post({ safetyStatus: 'warning' })).status, 400, 'для «Внимание» нужна причина');
      assert.equal((await post({ safetyStatus: 'warning', safetyNote: 'Нет официальной страницы' })).status, 201);

      const created = await post({ title: 'Тестовый Шутер', genres: ['shooter', 'coop'], links: [{ store: 'gog', url: 'https://www.gog.com/game/x' }, { store: 'official', url: 'https://studio.example.org' }] });
      assert.equal(created.status, 201);
      const g = (await anon.get('/api/games/' + created.json.slug)).json;
      assert.equal(g.links.length, 2);
      assert.deepEqual(g.genres.map((x) => x.slug).sort(), ['coop', 'shooter']);
      assert.equal(g.safety.status, 'verified');
      assert.ok(g.safety.checkedAt);
      assert.equal((await anon.get('/api/games?q=' + encodeURIComponent('тестовый шутер'))).json.total, 1);
      const raw = (await admin.get('/api/admin/games/' + created.json.id)).json;
      assert.equal(raw.links.length, 2);
      const edited = await admin.put('/api/admin/games/' + created.json.id, gamePayload({ title: 'Тестовый Шутер 2', genres: ['rpg'], links: [], safetyStatus: 'unchecked' }));
      assert.equal(edited.status, 200);
      const g2 = (await anon.get('/api/games/' + created.json.slug)).json;
      assert.equal(g2.title, 'Тестовый Шутер 2');
      assert.equal(g2.links.length, 0);
      assert.deepEqual(g2.genres.map((x) => x.slug), ['rpg']);
      assert.equal((await anon.get('/api/games?q=' + encodeURIComponent('шутер 2'))).json.total, 1, 'поисковый индекс обновился');
      assert.equal((await anon.get('/api/games?q=' + encodeURIComponent('тестовый шутер') + '&genre=shooter')).json.total, 0);
      // одинаковые названия получают разные slug
      const dup1 = await post({ title: 'Одинаковое Имя' });
      const dup2 = await post({ title: 'Одинаковое Имя' });
      assert.notEqual(dup1.json.slug, dup2.json.slug);
      // удаление
      assert.equal((await admin.del('/api/admin/games/' + created.json.id)).status, 200);
      assert.equal((await anon.get('/api/games/' + created.json.slug)).status, 404);
      assert.equal((await admin.del('/api/admin/games/' + created.json.id)).status, 404);
      assert.equal((await new Client(ctx.base).post('/api/admin/games', gamePayload())).status, 401);
    });

    test('XSS: опасные символы в названии экранируются в HTML-метатегах и SVG', async () => {
      const evil = 'Evil"><script>alert(1)</script><img src=x onerror=alert(2)>';
      const c = await admin.post('/api/admin/games', gamePayload({ title: evil, shortDesc: 'Описание "><svg onload=alert(3)>' }));
      assert.equal(c.status, 201);
      const html = (await anon.get('/games/' + c.json.slug)).text;
      assert.ok(!html.includes('<script>alert(1)'), 'сырой <script> не должен попасть в HTML');
      assert.ok(!html.includes('<img src=x'), 'сырой <img> не должен попасть в HTML');
      assert.ok(!html.includes('<svg onload'), 'сырой <svg> не должен попасть в HTML');
      assert.match(html, /&lt;script&gt;/);
      const svg = await anon.get(`/art/game/${c.json.slug}/cover.svg`);
      assert.equal(svg.status, 200);
      assert.match(svg.headers.get('content-type'), /image\/svg\+xml/);
      assert.ok(!svg.text.includes('<script>'));
      assert.match(svg.headers.get('content-security-policy'), /default-src 'none'/);
      await admin.del('/api/admin/games/' + c.json.id);
    });

    test('SEO: спецпоследовательности $& и $\' в названии не ломают HTML', async () => {
      const c = await admin.post('/api/admin/games', gamePayload({ title: "Цена $& и $' тест", shortDesc: "Описание с $` и $$ внутри игры" }));
      assert.equal(c.status, 201);
      const html = (await anon.get('/games/' + c.json.slug)).text;
      assert.equal((html.match(/<\/html>/g) || []).length, 1, 'документ не должен дублироваться');
      assert.equal((html.match(/<title>/g) || []).length, 1);
      assert.ok(html.includes("<title>Цена $&amp; и $&#39; тест"), 'название вставлено как есть');
      assert.ok(!html.includes('<!--SEO-->'));
      await admin.del('/api/admin/games/' + c.json.id);
    });

    test('блокировка пользователя завершает сессии и запрещает вход', async () => {
      const victim = new Client(ctx.base);
      const { r, name } = await register(victim);
      const id = r.json.user.id;
      assert.equal((await victim.post('/api/admin/users/' + id + '/ban')).status, 403, 'не-админ не может блокировать');
      assert.equal((await admin.post('/api/admin/users/' + id + '/ban')).status, 200);
      assert.equal((await victim.get('/api/auth/me')).json.user, null, 'сессия заблокированного не действует');
      const login = await new Client(ctx.base).post('/api/auth/login', { login: name, password: PASS });
      assert.equal(login.status, 403);
      assert.equal((await admin.post('/api/admin/users/' + id + '/unban')).status, 200);
      assert.equal((await new Client(ctx.base).post('/api/auth/login', { login: name, password: PASS })).status, 200);
      const me = (await admin.get('/api/auth/me')).json.user;
      assert.equal((await admin.post('/api/admin/users/' + me.id + '/ban')).status, 400, 'нельзя заблокировать себя');
      const list = (await admin.get('/api/admin/users?q=' + encodeURIComponent('%'))).json;
      assert.equal(list.total, 0, 'спецсимвол в поиске пользователей экранируется');
      assert.ok((await admin.get('/api/admin/users?q=' + name.slice(0, 5))).json.total >= 1);
    });

    test('ограничение частоты: вход блокируется по IP', async () => {
      const limited = await createApp({
        db: ctx.db,
        cfg: { ...ctx.cfg, limits: { ...ctx.cfg.limits, login: { windowMs: 60_000, limit: 3 } } },
      });
      const srv = await listen(limited);
      try {
        const c = new Client(`http://127.0.0.1:${srv.address().port}`);
        const codes = [];
        for (let i = 0; i < 5; i++) codes.push((await c.post('/api/auth/login', { login: 'x' + i, password: 'whatever-' + i })).status);
        assert.deepEqual(codes, [401, 401, 401, 429, 429]);
      } finally { srv.close(); }
    });

    test('sitemap, robots, SPA-маршруты, 404', async () => {
      const slug = (await anon.get('/api/games?limit=1')).json.items[0].slug;
      const sm = await anon.get('/sitemap.xml');
      assert.match(sm.headers.get('content-type'), /xml/);
      assert.ok(sm.text.includes(`/games/${slug}`));
      assert.match((await anon.get('/robots.txt')).text, /Disallow: \/api\//);
      assert.equal((await anon.get('/games')).status, 200);
      assert.match((await anon.get('/admin')).text, /noindex/);
      const js = await anon.get('/js/not-exist.js');
      assert.equal(js.status, 404);
      assert.ok(!js.text.includes('<html'), 'несуществующий файл не должен отдавать index.html');
      const api404 = await anon.get('/api/unknown');
      assert.equal(api404.status, 404);
      assert.ok(api404.json.error);
      assert.equal((await anon.req('POST', '/api/auth/login', '{bad json')).status, 400);
      const cover = await anon.get(`/art/game/${slug}/cover.svg`);
      assert.match(cover.text, /^<svg/);
      assert.equal((await anon.get('/art/game/nope/cover.svg')).status, 404);
    });

    test('быстрый поиск и мои отзывы', async () => {
      const s = (await anon.get('/api/search?q=' + encodeURIComponent('Лунн'))).json;
      assert.equal(s.games[0].title, 'Лунный садовник');
      assert.deepEqual((await anon.get('/api/search?q=a')).json, { games: [], news: [] });
      const u = new Client(ctx.base);
      await register(u);
      const slug = (await anon.get('/api/games?q=dust')).json.items[0].slug;
      await u.post(`/api/games/${slug}/reviews`, { rating: 4, body: 'Хорошая гоночная игра с отличной физикой.' });
      const mine = (await u.get('/api/auth/my-reviews')).json.items;
      assert.equal(mine.length, 1);
      assert.equal(mine[0].gameSlug, slug);
      assert.equal((await anon.get('/api/auth/my-reviews')).status, 401);
    });
  });
}
