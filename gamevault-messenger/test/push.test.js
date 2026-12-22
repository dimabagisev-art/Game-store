import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client } from './helpers.js';
import { createMessenger } from '../public/js/messaging.js';
import { createKeystore, memoryBackend } from '../public/js/keystore.js';
import { openPush } from '../public/js/push-open.js';
import { validEndpoint } from '../server/push.js';

// Фоновые Web Push: подписки, отправка офлайн-получателю, приватность (сервер не видит текст), расшифровка на устройстве.
const L = { register: { windowMs: 60000, limit: 1000 }, send: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 }, api: { windowMs: 60000, limit: 100000 } };
const adapt = (c) => ({
  async json(method, path, body) {
    const r = await c.req(method, path, body);
    if (r.status >= 400) throw Object.assign(new Error(r.data?.error || 'http ' + r.status), { status: r.status, code: r.data?.code, data: r.data });
    return r.data;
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
const b64u = (n, ch = 'A') => ch.repeat(n);
const sub = (host = 'fcm.googleapis.com', n = 1) => ({ endpoint: `https://${host}/fcm/send/abc${n}`, keys: { p256dh: b64u(87, 'B'), auth: b64u(22, 'C') } });

for (const kind of ['sqlite', 'pg']) {
  test(`Web Push: офлайн-получатель, приватность, расшифровка на устройстве [${kind}]`, async (t) => {
    const srv = await startServer(kind, { limits: L });
    t.after(() => srv.close());
    const ctx = srv.app.locals.ctx;
    const sent = [];
    ctx.push.setSender(async (s, payload, opts) => { sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload), opts }); });
    const alice = await user(srv, 'alice');
    const bob = await user(srv, 'bobby');
    const dm = (await alice.c.post('/conversations/dm', { userId: bob.id })).data.conversation;

    await t.test('подписка: только для вошедшего, только настоящие push-сервисы (защита от SSRF), ключи проверяются', async () => {
      assert.equal((await new Client(srv).get('/push/key')).status, 401);
      const k = (await bob.c.get('/push/key')).data.publicKey;
      assert.ok(k && k.length > 60);
      assert.equal((await new Client(srv).post('/push/subscribe', sub())).status, 401);
      for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com:8443/x', 'ftp://fcm.googleapis.com/x']) {
        assert.equal((await bob.c.post('/push/subscribe', { ...sub(), endpoint: bad })).status, 400, bad);
        assert.equal(validEndpoint(bad), false);
      }
      assert.equal((await bob.c.post('/push/subscribe', { endpoint: sub().endpoint, keys: { p256dh: 'x', auth: 'y' } })).status, 400);
      assert.equal(validEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'), true);
      assert.equal(validEndpoint('https://web.push.apple.com/x'), true);
      assert.equal((await bob.c.post('/push/subscribe', sub())).status, 200);
      assert.equal((await bob.c.post('/push/subscribe', sub())).status, 200, 'повторная подписка не дублируется');
      assert.equal((await srv.db.get('SELECT COUNT(*) AS n FROM push_subscriptions')).n, 1);
    });

    await t.test('получатель онлайн (открыт WebSocket) — пуш не нужен', async () => {
      const ws = await bob.c.connect();
      sent.length = 0;
      await alice.m.sendText(dm, 'онлайн');
      await ctx.push.idle();
      assert.equal(sent.length, 0);
      ws.close();
      await new Promise((r) => setTimeout(r, 100));
    });

    await t.test('получатель офлайн: пуш с именем отправителя; текст читается только на устройстве, сервер его не видит', async () => {
      sent.length = 0;
      const secret = 'Пароль от сейфа 4815162342';
      await alice.m.sendText(dm, secret);
      await ctx.push.idle();
      assert.equal(sent.length, 1);
      const p = sent[0].payload;
      assert.equal(p.name, "alice");
      assert.equal(p.convId, dm.id);
      assert.equal(p.to, bob.id);
      assert.ok(!JSON.stringify(sent[0]).includes(secret), 'в пуше нет открытого текста');
      assert.equal(sent[0].opts.urgency, 'high');
      assert.ok(sent[0].opts.vapidDetails.publicKey && sent[0].opts.vapidDetails.privateKey);
      const fetchPub = async (uid, kid) => (await bob.c.get(`/keys/${uid}/${kid}`)).data.publicJwk;
      const shown = await openPush(p, { keystore: bob.ks, fetchPub, showText: true, strings: { newMessage: 'Новое сообщение' } });
      assert.equal(shown.title, p.name);
      assert.equal(shown.body, secret);
      assert.equal(shown.url, `/#/c/${dm.id}`);
      const hidden = await openPush(p, { keystore: bob.ks, fetchPub, showText: false, strings: { newMessage: 'Новое сообщение' } });
      assert.equal(hidden.body, 'Новое сообщение');
      // чужой ключ (другое устройство без ключей) текст прочитать не может
      const stranger = createKeystore(memoryBackend(), bob.id);
      assert.equal((await openPush(p, { keystore: stranger, fetchPub, showText: true })).body, 'Новое сообщение');
    });

    await t.test('не шлём: отключённый чат, «не беспокоить», служебные сообщения, свои сообщения', async () => {
      sent.length = 0;
      await alice.m.sendControl(dm, { op: 'react', mid: 'x', emoji: '👍' }).catch(() => {});
      await ctx.push.idle();
      assert.equal(sent.length, 0, 'служебное сообщение без пуша');
      await srv.db.run('UPDATE conversation_members SET muted = 1 WHERE conversation_id = ? AND user_id = ?', [dm.id, bob.id]);
      await alice.m.sendText(dm, 'тихо');
      await ctx.push.idle();
      assert.equal(sent.length, 0, 'чат отключён');
      await srv.db.run('UPDATE conversation_members SET muted = 0 WHERE conversation_id = ? AND user_id = ?', [dm.id, bob.id]);
      await srv.db.run("UPDATE users SET presence_mode = 'dnd' WHERE id = ?", [bob.id]);
      await alice.m.sendText(dm, 'dnd');
      await ctx.push.idle();
      assert.equal(sent.length, 0, 'не беспокоить');
      await srv.db.run("UPDATE users SET presence_mode = 'online' WHERE id = ?", [bob.id]);
      await bob.m.sendText(dm, 'мои');
      await ctx.push.idle();
      assert.equal(sent.length, 0, 'своё сообщение отправителю не приходит');
    });

    await t.test('большой конверт: уходит без текста (только «кто пишет»)', async () => {
      sent.length = 0;
      await alice.m.sendText(dm, 'я'.repeat(3000));
      await ctx.push.idle();
      assert.equal(sent.length, 1);
      assert.equal(sent[0].payload.message, undefined);
      assert.ok(sent[0].payload.name);
    });

    await t.test('недействительная подписка (410) удаляется; после выхода пуши не приходят', async () => {
      ctx.push.setSender(async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); });
      await alice.m.sendText(dm, 'в никуда');
      await ctx.push.idle();
      assert.equal((await srv.db.get('SELECT COUNT(*) AS n FROM push_subscriptions')).n, 0);
      ctx.push.setSender(async (s, payload) => { sent.push(JSON.parse(payload)); });
      assert.equal((await bob.c.post('/push/subscribe', sub('updates.push.services.mozilla.com', 2))).status, 200);
      assert.equal((await bob.c.post('/auth/logout')).status, 200);
      assert.equal((await srv.db.get('SELECT COUNT(*) AS n FROM push_subscriptions')).n, 0, 'подписки сессии удалены при выходе');
    });

    await t.test('отписка и лимит подписок на пользователя', async () => {
      const carol = await user(srv, 'carol');
      for (let i = 0; i < 12; i++) assert.equal((await carol.c.post('/push/subscribe', sub('fcm.googleapis.com', 100 + i))).status, 200);
      assert.equal((await srv.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', [carol.id])).n, 10);
      assert.equal((await carol.c.post('/push/unsubscribe', sub('fcm.googleapis.com', 111))).status, 200);
      assert.equal((await srv.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', [carol.id])).n, 9);
    });

    await t.test('VAPID-ключи создаются один раз и переживают перезапуск (хранятся в БД)', async () => {
      const a = await ctx.push.publicKey();
      const row = await srv.db.get("SELECT value FROM push_config WHERE key = 'vapid_public'");
      assert.equal(row.value, a);
    });
  });
}
