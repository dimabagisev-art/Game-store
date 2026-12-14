import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client } from './helpers.js';
import { createMessenger } from '../public/js/messaging.js';
import { createKeystore, memoryBackend } from '../public/js/keystore.js';

const adapt = (c) => ({
  async json(method, path, body) {
    const r = await c.req(method, path, body);
    if (r.status >= 400) throw Object.assign(new Error(r.data?.error || 'http ' + r.status), { status: r.status, code: r.data?.code, data: r.data });
    return r.data;
  },
  async upload(path, bytes) {
    const r = await c.req('POST', path, Buffer.from(bytes), { raw: true, headers: { 'Content-Type': 'application/octet-stream' } });
    if (r.status >= 400) throw Object.assign(new Error(r.data?.error), { status: r.status });
    return r.data;
  },
  async download(path) {
    const r = await c.req('GET', path);
    if (r.status >= 400) throw Object.assign(new Error('http ' + r.status), { status: r.status });
    return new Uint8Array(r.data);
  },
});

async function user(srv, name) {
  const c = new Client(srv);
  const r = await c.register(name);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.user.id;
  const ks = createKeystore(memoryBackend(), id);
  const m = createMessenger({ api: adapt(c), keystore: ks, me: { id } });
  assert.equal(await m.init(), 'ready');
  return { c, id, ks, m, name };
}
async function messages(u, convId) {
  const conv = (await u.c.get(`/conversations/${convId}`)).data.conversation;
  const list = (await u.c.get(`/conversations/${convId}/messages`)).data.items;
  const out = [];
  for (const msg of list) out.push({ msg, ...(await u.m.decrypt(conv, msg)) });
  return { conv, out };
}

for (const kind of ['sqlite', 'pg']) {
  test(`E2EE через настоящий сервер [${kind}]`, async (t) => {
    const srv = await startServer(kind, { limits: { register: { windowMs: 60000, limit: 1000 }, send: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 } } });
    t.after(() => srv.close());
    const alice = await user(srv, 'alice');
    const bob = await user(srv, 'bobby');
    const carol = await user(srv, 'carol');

    const dm = (await alice.c.post('/conversations/dm', { userId: bob.id })).data.conversation;

    await t.test('текст: Bob читает, Alice читает свою копию, сервер видит только шифртекст', async () => {
      const secret = 'Очень секретное сообщение 12345';
      await alice.m.sendText(dm, secret, { reply: { mid: 'x' } });
      const b = await messages(bob, dm.id);
      assert.equal(b.out.length, 1);
      assert.equal(b.out[0].payload.body, secret);
      assert.deepEqual(b.out[0].payload.reply, { mid: 'x' });
      const a = await messages(alice, dm.id);
      assert.equal(a.out[0].payload.body, secret);
      const rows = await srv.db.all('SELECT envelope FROM message_envelopes');
      assert.ok(rows.every((r) => !r.envelope.includes('секрет') && !r.envelope.includes('12345')));
      const dump = JSON.stringify(await srv.db.all('SELECT * FROM messages'));
      assert.ok(!dump.includes('секрет'));
    });

    await t.test('Carol (не участник) не получает ни сообщений, ни расшифровки', async () => {
      assert.equal((await carol.c.get(`/conversations/${dm.id}/messages`)).status, 404);
    });

    await t.test('сервер не может подсунуть конверт из другого сообщения', async () => {
      await alice.m.sendText(dm, 'второе');
      const { conv, out } = await messages(bob, dm.id);
      const [m1, m2] = out.map((x) => x.msg);
      const swapped = { ...m2, envelope: m1.envelope };
      assert.equal((await bob.m.decrypt(conv, swapped)).ok, false);
      assert.equal((await bob.m.decrypt({ ...conv, id: 999 }, m1)).ok, false);
      assert.equal((await bob.m.decrypt(conv, { ...m1, senderId: carol.id })).ok, false);
    });

    await t.test('правка: новая ревизия читается, старая не подходит к новой', async () => {
      const { out } = await messages(alice, dm.id);
      const mine = out[0].msg;
      await alice.m.edit(dm, mine, { t: 'text', body: 'исправлено' });
      const b = await messages(bob, dm.id);
      const edited = b.out.find((x) => x.msg.mid === mine.mid);
      assert.equal(edited.msg.rev, 1);
      assert.equal(edited.payload.body, 'исправлено');
      assert.ok(edited.msg.editedAt);
    });

    await t.test('реакции и служебные сообщения (kind c)', async () => {
      const { out } = await messages(bob, dm.id);
      await bob.m.sendControl(dm, { op: 'react', target: out[0].msg.mid, emoji: '👍', on: true });
      const a = await messages(alice, dm.id);
      const ctl = a.out.find((x) => x.msg.kind === 'c');
      assert.equal(ctl.payload.emoji, '👍');
    });

    await t.test('файл: шифруется на клиенте, получатель расшифровывает, сервер хранит шифртекст', async () => {
      const bytes = new Uint8Array(50_000).map((_, i) => (i * 7) % 256);
      await alice.m.sendFile(dm, bytes, { name: 'photo.png', type: 'image/png' }, 'смотри');
      const { out } = await messages(bob, dm.id);
      const f = out.map((x) => x.payload).find((p) => p?.t === 'file');
      assert.equal(f.name, 'photo.png'); assert.equal(f.caption, 'смотри');
      assert.deepEqual(await bob.m.openFile(f), bytes);
      const stored = await srv.db.get('SELECT data FROM blobs WHERE id = ?', [f.blob]);
      assert.notDeepEqual(new Uint8Array(stored.data).subarray(0, 32), bytes.subarray(0, 32));
      await assert.rejects(carol.m.openFile(f), 'посторонний не скачает');
      await assert.rejects(bob.m.openFile({ ...f, key: alice.m && f.key.split('').reverse().join('') }));
    });

    await t.test('группа: все участники читают, вышедший — нет; новый не видит историю', async () => {
      const g = (await alice.c.post('/conversations/group', { title: 'Trio', memberIds: [bob.id, carol.id] })).data.conversation;
      await alice.m.sendText(g, 'всем привет');
      for (const u of [alice, bob, carol]) {
        const r = await messages(u, g.id);
        assert.equal(r.out[0].payload.body, 'всем привет', u.name);
      }
      await alice.c.del(`/conversations/${g.id}/members/${carol.id}`);
      const g2 = (await alice.c.get(`/conversations/${g.id}`)).data.conversation;
      await alice.m.sendText(g2, 'без Carol');
      assert.equal((await carol.c.get(`/conversations/${g.id}/messages`)).status, 404);
      assert.equal((await messages(bob, g.id)).out.length, 2);
      // Bob пишет, пока у него устаревший список участников — клиент сам повторяет отправку
      const stale = (await bob.c.get(`/conversations/${g.id}`)).data.conversation;
      await alice.c.post(`/conversations/${g.id}/members`, { userIds: [carol.id] });
      await bob.m.sendText(stale, 'после добавления');
      const c = await messages(carol, g.id);
      assert.deepEqual(c.out.map((x) => x.payload?.body), ['после добавления'], 'видно только сообщения после вступления');
    });

    await t.test('смена ключа собеседника: отправка блокируется до подтверждения', async () => {
      assert.equal((await bob.m.trustOf(alice.id)).state, 'trusted');
      const old = await alice.m.currentKeyOf(alice.id, { fresh: true });
      await alice.m.resetKeys();
      const state = await bob.m.trustOf(alice.id);
      assert.equal(state.state, 'changed');
      assert.notEqual(state.keyId, old.keyId);
      const conv = (await bob.c.get(`/conversations/${dm.id}`)).data.conversation;
      await assert.rejects(bob.m.sendText(conv, 'после смены'), (e) => e.code === 'key_changed_unverified');
      const n1 = await bob.m.safety(alice.id);
      assert.equal(n1, await alice.m.safety(bob.id), 'номера безопасности совпадают у обеих сторон');
      await bob.m.acceptKey(alice.id, { verified: true });
      await bob.m.sendText(conv, 'после подтверждения');
      const a = await messages(alice, dm.id);
      assert.equal(a.out.at(-1).payload.body, 'после подтверждения');
      // старые сообщения, адресованные старому ключу, Alice читает через связку ключей
      assert.equal(a.out[0].payload.body, 'исправлено');
    });

    await t.test('новое устройство без ключей: нужна копия, потом всё читается', async () => {
      const ks2 = createKeystore(memoryBackend(), alice.id);
      const m2 = createMessenger({ api: adapt(alice.c), keystore: ks2, me: { id: alice.id } });
      assert.equal(await m2.init(), 'restore_needed');
      const { exportBackup, importBackup } = await import('../public/js/crypto.js');
      const blob = await exportBackup(await alice.ks.exportRecords(), 'backup-phrase-123', { iter: 100_000 });
      assert.equal((await alice.c.put('/key-backup', { blob })).status, 200);
      const got = (await alice.c.get('/key-backup')).data.backup.blob;
      await ks2.importRecords(await importBackup(got, 'backup-phrase-123'));
      assert.equal(await m2.init(), 'ready');
      const conv = (await alice.c.get(`/conversations/${dm.id}`)).data.conversation;
      const list = (await alice.c.get(`/conversations/${dm.id}/messages`)).data.items;
      const texts = [];
      for (const msg of list) texts.push((await m2.decrypt(conv, msg)).payload?.body);
      assert.ok(texts.includes('исправлено') && texts.includes('после подтверждения'));
    });
  });
}
