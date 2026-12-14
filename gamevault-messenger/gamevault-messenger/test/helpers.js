import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { loadConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { seedAdmin } from '../server/seed.js';
import { keyIdOf } from '../server/routes/users.js';

/** Запускает сервер на свободном порту. kind: 'sqlite' | 'pg' (PGlite — настоящий PostgreSQL в WebAssembly). */
export async function startServer(kind = 'sqlite', over = {}) {
  const base = {
    sqlitePath: ':memory:',
    bcryptCost: 4,
    secret: 'test-secret-test-secret-test-secret',
    bot: { formTokenMinAgeMs: 0 },
    adminEmail: 'admin@example.com',
    adminPassword: 'AdminPass-12345',
    ...over,
  };
  let pglite = null;
  if (kind === 'pg') {
    const { PGlite } = await import('@electric-sql/pglite');
    pglite = new PGlite();
    base.pgliteInstance = pglite;
  }
  const cfg = loadConfig(base);
  const db = await openDb(cfg);
  await seedAdmin(db, cfg);
  const app = await createApp({ db, cfg });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  app.locals.hub.attach(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    cfg, db, app, origin, hub: app.locals.hub, mailer: app.locals.mailer,
    async close() {
      await app.locals.hub.close();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      await db.close();
    },
  };
}

export class Client {
  constructor(srv) { this.srv = srv; this.jar = new Map(); this.events = []; }
  /** Cookie-jar как в браузере: несколько cookie одновременно (сессия + идентификатор устройства). */
  get cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  set cookie(v) { if (!v) this.jar.clear(); }
  async req(method, path, body, { headers = {}, raw = false } = {}) {
    const h = { 'X-Requested-With': 'gamevault', ...headers };
    let payload;
    if (raw) payload = body;
    else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.cookie) h.Cookie = this.cookie;
    const r = await fetch(this.srv.origin + '/api' + path, { method, headers: h, body: payload });
    const set = r.headers.getSetCookie?.() || [];
    for (const c of set) {
      const [pair] = c.split(';');
      const [name, val] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
      if (/expires=Thu, 01 Jan 1970|max-age=0/i.test(c) || val === '') this.jar.delete(name);
      else this.jar.set(name, val);
    }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, headers: r.headers };
  }
  get(p, o) { return this.req('GET', p, undefined, o); }
  post(p, b, o) { return this.req('POST', p, b ?? {}, o); }
  put(p, b, o) { return this.req('PUT', p, b ?? {}, o); }
  patch(p, b, o) { return this.req('PATCH', p, b ?? {}, o); }
  del(p, o) { return this.req('DELETE', p, undefined, o); }

  async register(username, over = {}) {
    const ft = (await this.get('/auth/form-token')).data.token;
    const r = await this.post('/auth/register', { username, email: `${username}@example.com`, password: 'Correct-Horse-9', displayName: username, ft, ...over });
    return r;
  }
  async login(identifier, password = 'Correct-Horse-9', extra = {}) {
    return this.post('/auth/login', { login: identifier, password, ...extra });
  }

  /** Подключает WebSocket; события копятся в this.events. */
  async connect() {
    const ws = new WebSocket(this.srv.origin.replace('http', 'ws') + '/ws', { headers: { Origin: this.srv.origin, Cookie: this.cookie } });
    this.ws = ws;
    ws.on('message', (d) => this.events.push(JSON.parse(d.toString())));
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); ws.once('unexpected-response', (_q, r) => rej(new Error('ws ' + r.statusCode))); });
    await this.waitEvent((e) => e.t === 'hello');
    return ws;
  }
  async waitEvent(pred, ms = 3000) {
    const t0 = Date.now();
    for (;;) {
      const i = this.events.findIndex(pred);
      if (i >= 0) return this.events.splice(i, 1)[0];
      if (Date.now() - t0 > ms) throw new Error('таймаут ожидания WS-события; есть: ' + JSON.stringify(this.events.map((e) => e.t)));
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

/** Ключ шифрования для серверных тестов (сервер проверяет только форму ключа и идентификаторы). */
export function makeKey() {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  return { pub, keyId: keyIdOf(pub) };
}

export const rnd = (n = 18) => crypto.randomBytes(n).toString('base64url');

/** Конверт-заглушка правильной формы (содержимое — случайные байты, как шифртекст). */
export const fakeEnvelope = (rk, sk) => ({ v: 1, e: rnd(32), s: rnd(32), i: rnd(12), c: rnd(40), rk, sk });

/** Решает proof-of-work задачу CAPTCHA так же, как клиент: ищет nonce с нужным числом нулевых бит SHA-256. */
export function solvePow({ challenge, bits }) {
  for (let n = 0; ; n++) {
    const h = crypto.createHash('sha256').update(challenge + n).digest();
    let need = bits, ok = true;
    for (let i = 0; i < h.length && need > 0; i++, need -= 8) {
      const mask = need >= 8 ? 0xff : (0xff << (8 - need)) & 0xff;
      if ((h[i] & mask) !== 0) { ok = false; break; }
    }
    if (ok) return String(n);
  }
}
