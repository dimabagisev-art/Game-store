// «Доказательство, что сервер не читает переписку»: после реальной отправки сообщений через настоящий клиентский код
// мы просматриваем ВСЕ таблицы базы и ВСЕ ответы админ-API: открытого текста там нет ни в каком виде.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client } from './helpers.js';
import { createMessenger } from '../public/js/messaging.js';
import { createKeystore, memoryBackend } from '../public/js/keystore.js';

const adapt = (c) => ({
  async json(method, path, body) { const r = await c.req(method, path, body); if (r.status >= 400) throw Object.assign(new Error(r.data?.error || 'http ' + r.status), { status: r.status, code: r.data?.code }); return r.data; },
  async upload(path, bytes) { const r = await c.req('POST', path, Buffer.from(bytes), { raw: true, headers: { 'Content-Type': 'application/octet-stream' } }); if (r.status >= 400) throw Object.assign(new Error(r.data?.error), { status: r.status }); return r.data; },
  async download(path) { const r = await c.req('GET', path); return new Uint8Array(r.data); },
});
async function user(srv, name) {
  const c = new Client(srv); const r = await c.register(name); assert.equal(r.status, 201);
  const id = r.data.user.id; const m = createMessenger({ api: adapt(c), keystore: createKeystore(memoryBackend(), id), me: { id } });
  assert.equal(await m.init(), 'ready'); return { c, id, m };
}
const variants = (s) => { const b = Buffer.from(s, 'utf8'); return [s, s.toLowerCase(), b.toString('base64'), b.toString('base64url'), b.toString('hex')].map((x) => x.replace(/=+$/, '')); };

for (const kind of ['sqlite', 'pg']) {
  test(`приватность: сервер и администратор не видят содержимого переписки [${kind}]`, async (t) => {
    const srv = await startServer(kind, { limits: { register: { windowMs: 60000, limit: 1000 }, send: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 } } });
    t.after(() => srv.close());
    const alice = await user(srv, 'alice'), bob = await user(srv, 'bobby');
    const dm = (await alice.c.post('/conversations/dm', { userId: bob.id })).data.conversation;
    const SECRET = 'ПАРОЛЬ-ОТ-СЕЙФА-Zebra-98127';
    const CAPTION = 'подпись-к-файлу-Quokka-55123';
    await alice.m.sendText(dm, SECRET);
    await alice.m.sendFile(dm, new Uint8Array(Buffer.from('СОДЕРЖИМОЕ-ФАЙЛА-Narwhal-77331')), { name: 'secret-plan.txt', mime: 'text/plain', size: 30 }, CAPTION);
    const all = [SECRET, CAPTION, 'СОДЕРЖИМОЕ-ФАЙЛА-Narwhal-77331'];

    await t.test('в таблицах базы нет открытого текста (UTF-8, base64, hex)', async () => {
      const tables = srv.cfg && (await srv.db.all(kind === 'pg' ? `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'` : `SELECT name FROM sqlite_master WHERE type = 'table'`)).map((x) => x.name);
      let rows = 0;
      for (const tbl of tables) {
        const data = await srv.db.all(`SELECT * FROM ${tbl}`);
        const dump = JSON.stringify(data, (k, v) => (v && v.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v)));
        rows += data.length;
        for (const s of all) for (const x of variants(s)) assert.ok(!dump.includes(x), `в таблице ${tbl} найден открытый текст «${s}»`);
        // и нет столбца, в котором мог бы лежать текст сообщения
        if (tbl === 'messages') assert.ok(!data.length || !Object.keys(data[0]).some((c) => /^(text|body|content|message)$/i.test(c)), 'в messages нет текстового столбца');
      }
      assert.ok(rows > 5, 'проверка действительно просмотрела данные');
    });

    await t.test('администратор со всеми правами не получает содержимого через админ-API', async () => {
      const owner = new Client(srv); assert.equal((await owner.login('admin@example.com', 'AdminPass-12345')).status, 200);
      const urls = ['/admin/users', '/admin/stats', '/admin/audit', '/admin/reports', '/admin/economy/transactions', `/admin/users/${alice.id}`, `/admin/users/${bob.id}`, `/conversations/${dm.id}`, `/conversations/${dm.id}/messages`, `/conversations/${dm.id}/transparency`];
      for (const u of urls) {
        const r = await owner.get(u);
        const txt = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
        for (const s of all) assert.ok(!txt.includes(s), `${u}: открытый текст в ответе`);
        if (/\/(messages|conversations\/\d+)$/.test(u) || u.endsWith('transparency')) assert.notEqual(r.status, 200, `${u}: владелец не участник — доступа к чату нет`);
      }
    });

    await t.test('окно «Прозрачность»: участнику отдаётся шифртекст и размеры, постороннему — 404', async () => {
      const r = await bob.c.get(`/conversations/${dm.id}/transparency`);
      assert.equal(r.status, 200);
      assert.ok(r.data.last.envelopeBytes > 50 && r.data.last.envelope.length > 50);
      assert.ok(!JSON.stringify(r.data).includes(SECRET));
      assert.deepEqual(r.data.columns.messages.filter((c) => /text|body|content/.test(c)), []);
      const carol = await user(srv, 'carol');
      assert.equal((await carol.c.get(`/conversations/${dm.id}/transparency`)).status, 404);
    });

    await t.test('получатель при этом читает сообщение (шифрование не ломает функции)', async () => {
      const conv = (await bob.c.get(`/conversations/${dm.id}`)).data.conversation;
      const list = (await bob.c.get(`/conversations/${dm.id}/messages`)).data.items;
      const dec = await bob.m.decrypt(conv, list[0]);
      assert.equal(dec.payload.body, SECRET);
    });
  });
}
