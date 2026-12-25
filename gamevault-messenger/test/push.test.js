import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { startServer, Client } from './helpers.js';
import { createMessenger } from '../public/js/messaging.js';
import { createKeystore, memoryBackend } from '../public/js/keystore.js';
import { sealFor, generateIdentity, openIdentity } from '../public/js/crypto.js';
import { endpointAllowed } from '../server/push.js';

// service worker подключает sw-crypto.js как классический скрипт — грузим его так же
function loadSwCrypto() {
  const g = { crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa };
  new Function('self', fs.readFileSync(new URL('../public/sw-crypto.js', import.meta.url), 'utf8'))(g);
  return g.GVMPush;
}
const GVMPush = loadSwCrypto();

const adapt = (c) => ({
  async json(method, path, body) {
    const r = await c.req(method, path, body);
    if (r.status >= 400) throw Object.assign(new Error(r.data?.error || 'http ' + r.status), { status: r.status, code: r.data?.code, data: r.data });
    return r.data;
  },
  async upload() { throw new Error('n/a'); }, async download() { throw new Error('n/a'); },
});
const FCM = 'https://fcm.googleapis.com/fcm/send/';
const subOf = (n = 'a') => ({
  endpoint: FCM + n + crypto.randomBytes(20).toString('base64url'),
  keys: { p256dh: crypto.createECDH('prime256v1').generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
});
async function user(srv, name) {
  const c = new Client(srv);
  const r = await c.register(name);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.user.id;
  const be = memoryBackend();
  const ks = createKeystore(be, id);
  const m = createMessenger({ api: adapt(c), keystore: ks, me: { id } });
  assert.equal(await m.init(), 'ready');
  return { c, id, ks, be, m, name };
}
const LIMITS = { limits: { register: { windowMs: 60000, limit: 1000 }, send: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 } } };

test('endpointAllowed: только настоящие push-сервисы (защита от SSRF)', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://web.push.apple.com/QAb', 'https://wns2-par02p.notify.windows.com/w/?token=x']) assert.equal(endpointAllowed(ok), true, ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://169.254.169.254/latest/meta-data', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/fcm.googleapis.com', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'ftp://fcm.googleapis.com/x', 'не адрес', '']) assert.equal(endpointAllowed(bad), false, bad);
});

for (const kind of ['sqlite', 'pg']) {
  test(`push: подписка, отправка, расшифровка в service worker [${kind}]`, async (t) => {
    const sent = [];
    const pushSender = async (sub, payload, opts) => { const hook = sent.hook; sent.push({ sub, payload: JSON.parse(payload), opts }); if (hook) throw hook; return { statusCode: 201 }; };
    const srv = await startServer(kind, { ...LIMITS, pushSender });
    t.after(() => srv.close());
    const alice = await user(srv, 'alice');
    const bob = await user(srv, 'bobby');
    const dm = (await alice.c.post('/conversations/dm', { userId: bob.id })).data.conversation;
    const bobSub = subOf('b');

    await t.test('ключ VAPID создаётся сервером и стабилен', async () => {
      const a = (await bob.c.get('/push/key')).data.publicKey, b = (await bob.c.get('/push/key')).data.publicKey;
      assert.match(a, /^[A-Za-z0-9_-]{87}$/); assert.equal(a, b);
      const row = await srv.db.get('SELECT COUNT(*) AS n FROM push_vapid'); assert.equal(Number(row.n), 1);
    });
    await t.test('без входа API закрыт; адреса вне белого списка и кривые ключи отклоняются', async () => {
      const anon = new Client(srv);
      assert.equal((await anon.get('/push/key')).status, 401);
      assert.equal((await bob.c.post('/push/subscribe', { subscription: { endpoint: 'https://127.0.0.1/x', keys: bobSub.keys } })).status, 400);
      assert.equal((await bob.c.post('/push/subscribe', { subscription: { endpoint: bobSub.endpoint, keys: { p256dh: 'x', auth: 'y' } } })).status, 400);
    });
    await t.test('подписка: создание, статус, смена подробности', async () => {
      assert.equal((await bob.c.post('/push/subscribe', { subscription: bobSub, detail: 'full' })).status, 201);
      assert.deepEqual((await bob.c.get('/push/status?endpoint=' + encodeURIComponent(bobSub.endpoint))).data, { subscribed: true, detail: 'full' });
      assert.equal((await alice.c.get('/push/status?endpoint=' + encodeURIComponent(bobSub.endpoint))).data.subscribed, false, 'чужую подписку не видно');
    });

    // собеседники должны знать ключи друг друга (TOFU-закрепление происходит при первом чтении)
    await bob.m.sendText(dm, 'привет от Боба');
    await alice.m.decrypt(dm, (await alice.c.get(`/conversations/${dm.id}/messages`)).data.items[0]);
    const bobConv = () => alice.c.get(`/conversations/${dm.id}`).then((r) => r.data.conversation);
    const flush = () => new Promise((r) => setTimeout(r, 120));

    await t.test('офлайн-получатель: push содержит имя и шифртекст; service worker показывает текст', async () => {
      sent.length = 0;
      await alice.m.sendText(dm, 'Секретный текст 😀 для Боба');
      await flush();
      assert.equal(sent.length, 1);
      const { sub, payload, opts } = sent[0];
      assert.equal(sub.endpoint, bobSub.endpoint);
      assert.equal(payload.name, 'alice'); assert.equal(payload.rid, bob.id); assert.ok(payload.env && payload.sk);
      assert.ok(!JSON.stringify(payload).includes('Секретный'), 'сервер не видит открытый текст');
      assert.equal(opts.urgency, 'high'); assert.equal(opts.vapidDetails.publicKey.length, 87);
      // Боб должен один раз прочитать сообщение, чтобы закрепить ключ Алисы
      const items = (await bob.c.get(`/conversations/${dm.id}/messages`)).data.items;
      for (const it of items) await bob.m.decrypt(dm, it);
      const d = await GVMPush.describePush(bob.be, payload);
      assert.deepEqual(d, { title: 'alice', body: 'Секретный текст 😀 для Боба' });
    });
    await t.test('подмена: чужой чат/ключ/конверт — только нейтральный текст', async () => {
      sent.length = 0; await alice.m.sendText(dm, 'ещё одно'); await flush();
      const p = sent[0].payload;
      assert.equal((await GVMPush.describePush(bob.be, { ...p, convId: p.convId + 1 })).body, 'Новое сообщение');
      assert.equal((await GVMPush.describePush(bob.be, { ...p, mid: 'другой-mid-0123456789' })).body, 'Новое сообщение');
      assert.equal((await GVMPush.describePush(bob.be, { ...p, senderId: 9999 })).body, 'Новое сообщение');
      const flipped = { ...p, env: { ...p.env, c: p.env.c.slice(0, -4) + (p.env.c.endsWith('AAAA') ? 'BBBB' : 'AAAA') } };
      assert.equal((await GVMPush.describePush(bob.be, flipped)).body, 'Новое сообщение');
      const stranger = await generateIdentity();
      assert.equal((await GVMPush.describePush(bob.be, { ...p, sk: stranger.pubJwk })).body, 'Новое сообщение');
      const fresh = memoryBackend(); // устройство без ключей
      assert.equal((await GVMPush.describePush(fresh, p)).body, 'Новое сообщение');
      assert.equal((await GVMPush.describePush(fresh, p)).title, 'alice');
    });
    await t.test('ключ отправителя не закреплён → текст не показываем', async () => {
      const unpinned = createKeystore(bob.be, bob.id);
      const be2 = { get: async (s, k) => (s === 'peers' ? undefined : bob.be.get(s, k)) };
      const p = sent[0].payload;
      assert.equal((await GVMPush.describePush(be2, p)).body, 'Новое сообщение');
      assert.ok(unpinned);
    });
    await t.test('режимы подробности: имя / без подробностей', async () => {
      await bob.c.post('/push/subscribe', { subscription: bobSub, detail: 'name' });
      sent.length = 0; await alice.m.sendText(dm, 'секрет 2'); await flush();
      assert.equal(sent[0].payload.env, undefined); assert.equal(sent[0].payload.name, 'alice');
      await bob.c.post('/push/subscribe', { subscription: bobSub, detail: 'none' });
      sent.length = 0; await alice.m.sendText(dm, 'секрет 3'); await flush();
      assert.equal(sent[0].payload.name, null); assert.equal(sent[0].payload.env, undefined);
      assert.deepEqual(await GVMPush.describePush(bob.be, sent[0].payload), { title: 'GameVault Messenger', body: 'Новое сообщение' });
      await bob.c.post('/push/subscribe', { subscription: bobSub, detail: 'full' });
    });
    await t.test('онлайн-получатель, «не беспокоить», без звука и служебные сообщения — без push', async () => {
      await bob.c.connect(); sent.length = 0;
      await alice.m.sendText(dm, 'ты онлайн'); await flush(); assert.equal(sent.length, 0, 'онлайн');
      bob.c.ws.close(); await new Promise((r) => setTimeout(r, 200));
      assert.equal((await bob.c.patch('/me/presence', { mode: 'dnd' })).status, 200);
      await alice.m.sendText(dm, 'dnd'); await flush(); assert.equal(sent.length, 0, 'dnd');
      await bob.c.patch('/me/presence', { mode: 'online' });
      await bob.c.patch(`/conversations/${dm.id}/me`, { muted: true });
      await alice.m.sendText(dm, 'mute'); await flush(); assert.equal(sent.length, 0, 'mute');
      await bob.c.patch(`/conversations/${dm.id}/me`, { muted: false });
      await alice.m.sendControl?.(dm, { op: 'react', mid: 'x', emoji: '👍' }).catch(() => {}); await flush();
      assert.equal(sent.length, 0, 'служебные (реакции)');
      await alice.m.sendText(dm, 'снова доступен'); await flush(); assert.equal(sent.length, 1);
    });
    await t.test('очень длинное сообщение: push без шифртекста, но с именем', async () => {
      sent.length = 0; await alice.m.sendText(dm, 'я'.repeat(3500)); await flush();
      assert.equal(sent.length, 1); assert.equal(sent[0].payload.env, undefined); assert.equal(sent[0].payload.name, 'alice');
    });
    await t.test('ошибка 410 удаляет подписку, остальные ошибки считаются и пишутся в журнал без адреса', async () => {
      sent.hook = Object.assign(new Error('boom'), { statusCode: 503 });
      await alice.m.sendText(dm, 'сбой'); await flush();
      const row = await srv.db.get('SELECT fails FROM push_subscriptions WHERE endpoint = ?', [bobSub.endpoint]);
      assert.equal(Number(row.fails), 1);
      const ev = await srv.db.all("SELECT summary, code FROM event_log WHERE type = 'push_error'");
      assert.ok(ev.length >= 1); assert.ok(!JSON.stringify(ev).includes('fcm.googleapis'));
      sent.hook = Object.assign(new Error('gone'), { statusCode: 410 });
      await alice.m.sendText(dm, 'gone'); await flush();
      assert.ok(!(await srv.db.get('SELECT id FROM push_subscriptions WHERE endpoint = ?', [bobSub.endpoint])));
      sent.hook = null;
    });
    await t.test('выход из аккаунта удаляет подписку; чужой endpoint переходит к новому владельцу; лимит устройств', async () => {
      assert.equal((await bob.c.post('/push/subscribe', { subscription: bobSub })).status, 201);
      assert.equal((await alice.c.post('/push/subscribe', { subscription: bobSub })).status, 201); // тот же браузер, вошёл другой человек
      assert.equal((await srv.db.get('SELECT user_id FROM push_subscriptions WHERE endpoint = ?', [bobSub.endpoint])).user_id, alice.id);
      await alice.c.post('/auth/logout');
      assert.ok(!(await srv.db.get('SELECT id FROM push_subscriptions WHERE endpoint = ?', [bobSub.endpoint])), 'каскад по сессии');
      for (let i = 0; i < 10; i++) assert.equal((await bob.c.post('/push/subscribe', { subscription: subOf('m' + i) })).status, 201);
      assert.equal((await bob.c.post('/push/subscribe', { subscription: subOf('z') })).status, 400);
      assert.equal((await bob.c.post('/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/x' })).data.removed, false);
    });
  });
}

test('sw-crypto совместим с crypto.js: собственный конверт расшифровывается', async () => {
  const me = await generateIdentity(), peer = await generateIdentity();
  const meK = await openIdentity({ keyId: me.keyId, pubJwk: me.pubJwk, privJwk: me.privJwk });
  const env = await sealFor(await openIdentity(peer), { keyId: me.keyId, pubJwk: me.pubJwk }, { t: 'poll', q: 'Идём?' }, { convId: 5, mid: 'abcdefghijklmnop', kind: 'm', rev: 0, senderId: 7, recipientId: 3 });
  const be = memoryBackend();
  const ks = createKeystore(be, 3); await ks.importRecords([{ ...me, current: true, createdAt: 1 }]); await ks.pin(7, peer.keyId);
  const pl = await GVMPush.decryptPush(be, { rid: 3, convId: 5, mid: 'abcdefghijklmnop', senderId: 7, env, sk: peer.pubJwk });
  assert.deepEqual(pl, { t: 'poll', q: 'Идём?' });
  assert.ok(meK);
});
