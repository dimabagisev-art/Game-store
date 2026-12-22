// Фоновые Web Push-уведомления (стандарт Web Push + VAPID, пакет web-push).
// Приватность: сервер НЕ видит текст сообщений. В пуш кладётся имя отправителя и тот же зашифрованный конверт, что и в чате
// (если он помещается в лимит ~4 КБ). Расшифровывает его service worker на устройстве получателя ключом из IndexedDB.
// Сам пуш дополнительно шифруется по RFC 8291 под ключ браузера получателя.
import webpush from 'web-push';

// Подписки принимаем только от настоящих push-сервисов браузеров (иначе сервер можно заставить ходить на любые адреса — SSRF).
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/i;
const B64U = /^[A-Za-z0-9_-]+$/;
const MAX_SUBS = 10;
const MAX_PAYLOAD = 3200; // байт; лимит push-сервисов ~4096 с учётом шифрования

export function validEndpoint(u) {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' && !x.port && !x.username && PUSH_HOSTS.test(x.hostname) && String(u).length <= 700;
  } catch { return false; }
}
export const validKeys = (k) => !!k && typeof k.p256dh === 'string' && typeof k.auth === 'string' && B64U.test(k.p256dh) && B64U.test(k.auth) && k.p256dh.length >= 80 && k.p256dh.length <= 100 && k.auth.length >= 16 && k.auth.length <= 32;

export function createPush({ db, hub, events, cfg = {}, env = process.env }) {
  let vapid = null;
  let sender = (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);
  const pending = new Set();
  const now = () => new Date().toISOString();

  /** VAPID-ключи: из переменных окружения (если заданы) или создаются один раз и хранятся в таблице push_config. */
  async function keys() {
    if (vapid) return vapid;
    let pub = env.VAPID_PUBLIC_KEY, priv = env.VAPID_PRIVATE_KEY;
    if (!pub || !priv) {
      const rows = await db.all("SELECT key, value FROM push_config WHERE key IN ('vapid_public', 'vapid_private')");
      const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      if (!m.vapid_public || !m.vapid_private) {
        const k = webpush.generateVAPIDKeys();
        await db.run("INSERT INTO push_config (key, value) VALUES ('vapid_public', ?) ON CONFLICT (key) DO NOTHING", [k.publicKey]);
        await db.run("INSERT INTO push_config (key, value) VALUES ('vapid_private', ?) ON CONFLICT (key) DO NOTHING", [k.privateKey]);
        const again = await db.all("SELECT key, value FROM push_config WHERE key IN ('vapid_public', 'vapid_private')");
        for (const r of again) m[r.key] = r.value;
      }
      pub = m.vapid_public; priv = m.vapid_private;
    }
    vapid = { subject: env.VAPID_SUBJECT || cfg.publicUrl || 'mailto:admin@gamevault.invalid', publicKey: pub, privateKey: priv };
    return vapid;
  }
  const publicKey = async () => (await keys()).publicKey;

  async function subscribe(userId, sessionId, { endpoint, keys: k }, ua) {
    await db.tx(async (t) => {
      const ex = await t.get('SELECT id FROM push_subscriptions WHERE endpoint = ?', [endpoint]);
      if (ex) await t.run('UPDATE push_subscriptions SET user_id = ?, session_id = ?, p256dh = ?, auth = ?, ua = ?, fails = 0 WHERE id = ?', [userId, sessionId || null, k.p256dh, k.auth, String(ua || '').slice(0, 200), ex.id]);
      else await t.run('INSERT INTO push_subscriptions (user_id, session_id, endpoint, p256dh, auth, ua, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [userId, sessionId || null, endpoint, k.p256dh, k.auth, String(ua || '').slice(0, 200), now()]);
      const all = await t.all('SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC', [userId]);
      for (const r of all.slice(MAX_SUBS)) await t.run('DELETE FROM push_subscriptions WHERE id = ?', [r.id]);
    });
  }
  const unsubscribe = (userId, endpoint) => db.run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [userId, endpoint]);
  const dropSession = (sessionId) => (sessionId ? db.run('DELETE FROM push_subscriptions WHERE session_id = ?', [sessionId]) : null);
  const dropUser = (userId) => db.run('DELETE FROM push_subscriptions WHERE user_id = ?', [userId]);
  const hasSub = async (userId) => !!(await db.get('SELECT 1 AS x FROM push_subscriptions WHERE user_id = ? LIMIT 1', [userId]));

  async function deliver(sub, body, { urgency = 'high', ttl = 3600, topic } = {}) {
    const v = await keys();
    try {
      await sender({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body, { vapidDetails: v, TTL: ttl, urgency, ...(topic ? { topic } : {}), timeout: 8000 });
      await db.run('UPDATE push_subscriptions SET last_ok_at = ?, fails = 0 WHERE id = ?', [now(), sub.id]);
      return true;
    } catch (e) {
      const st = e?.statusCode;
      if (st === 404 || st === 410 || st === 401 || st === 403) await db.run('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]); // подписка недействительна
      else { await db.run('UPDATE push_subscriptions SET fails = fails + 1 WHERE id = ?', [sub.id]); await db.run('DELETE FROM push_subscriptions WHERE id = ? AND fails >= 20', [sub.id]); }
      try { events?.log({ type: 'push_failed', level: 'warning', userId: sub.user_id, result: 'error', code: String(st || e?.code || 'ERR'), summary: 'Не удалось отправить push-уведомление' }); } catch { /* журнал недоступен */ }
      return false;
    }
  }

  /**
   * Новое сообщение: пуш получателям, которых сейчас нет онлайн (нет WebSocket), кроме отключивших чат и «не беспокоить».
   * msg — то, что ушло бы по WebSocket (с конвертом этого получателя). Не блокирует отправку: вызывающий не ждёт.
   */
  function notifyMessage({ convId, senderId, mid, seq, recipients }) {
    const p = (async () => {
      const offline = recipients.filter((r) => r.uid !== senderId && !hub?.isOnline(r.uid));
      if (!offline.length) return;
      const ids = offline.map((r) => r.uid);
      const ph = ids.map(() => '?').join(',');
      const ok = await db.all(
        `SELECT cm.user_id FROM conversation_members cm JOIN users u ON u.id = cm.user_id
         WHERE cm.conversation_id = ? AND cm.user_id IN (${ph}) AND cm.muted = 0 AND u.status = 'active' AND u.presence_mode <> 'dnd'
           AND EXISTS (SELECT 1 FROM push_subscriptions s JOIN sessions se ON se.id = s.session_id WHERE s.user_id = cm.user_id AND se.expires_at > ?)`,
        [convId, ...ids, now()]
      );
      if (!ok.length) return;
      const sender_ = await db.get('SELECT display_name FROM users WHERE id = ?', [senderId]);
      for (const { user_id: uid } of ok) {
        const r = offline.find((x) => x.uid === uid);
        const base = { v: 1, t: 'msg', to: uid, convId, mid, seq, senderId, name: String(sender_?.display_name || '').slice(0, 60), url: `/#/c/${convId}` };
        let body = JSON.stringify({ ...base, message: r.message });
        if (Buffer.byteLength(body) > MAX_PAYLOAD) body = JSON.stringify(base); // слишком большой конверт: без текста, только «кто пишет»
        const subs = await db.all('SELECT s.* FROM push_subscriptions s JOIN sessions se ON se.id = s.session_id WHERE s.user_id = ? AND se.expires_at > ?', [uid, now()]);
        await Promise.all(subs.map((s) => deliver(s, body, { topic: `c${convId}`.slice(0, 32) })));
      }
    })().catch((e) => console.error('[push] error:', e.message)).finally(() => pending.delete(p));
    pending.add(p);
    return p;
  }

  return { publicKey, subscribe, unsubscribe, dropSession, dropUser, hasSub, notifyMessage, idle: () => Promise.all([...pending]), setSender(fn) { sender = fn; }, validEndpoint, validKeys };
}
