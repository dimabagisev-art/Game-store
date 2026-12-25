import * as webpush from 'web-push';
import { nowIso } from './util.js';

/**
 * Web Push (уведомления, когда сайт закрыт или вы не в сети).
 *
 * Как это сочетается со сквозным шифрованием:
 *  - сервер НЕ знает текст сообщений, поэтому он кладёт в push тот же шифртекст (конверт), который уже хранится у получателя;
 *  - расшифровывает его service worker на устройстве получателя (ключи лежат в IndexedDB этого же сайта, см. public/sw-crypto.js);
 *  - сам push дополнительно шифруется стандартом Web Push (RFC 8291) ключом подписки, поэтому Google/Apple/Mozilla видят только шифртекст.
 *  - имя отправителя и название группы сервер знает и так — они передаются в том же зашифрованном push.
 * Уровни подробности подписки: full (имя + текст), name (только имя), none («Новое сообщение»).
 */

export const DETAILS = ['full', 'name', 'none'];
const MAX_SUBS = 10;
const PAYLOAD_LIMIT = 3600; // лимит Web Push — 4078 байт после шифрования, оставляем запас
const MAX_FANOUT = 200;

// Сервер отправляет запрос на адрес, который прислал клиент, поэтому принимаем только адреса известных push-сервисов (защита от SSRF).
const HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge, Opera, Samsung Internet, Brave и др.
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^web\.push\.apple\.com$/, // Safari / iOS PWA
  /^[a-z0-9-]+\.notify\.windows\.com$/, // старый Edge / WNS
];
export function endpointAllowed(endpoint, extra = []) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const host = u.hostname.toLowerCase();
  return [...HOSTS, ...extra].some((re) => re.test(host));
}
const B64U = /^[A-Za-z0-9_-]+$/;
const validKeys = (k) => k && typeof k.p256dh === 'string' && typeof k.auth === 'string' && B64U.test(k.p256dh) && B64U.test(k.auth)
  && k.p256dh.length === 87 && k.auth.length >= 22 && k.auth.length <= 24;

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

export function createPush({ db, cfg, events, hub, sender = webpush.sendNotification }) {
  let vapid = null;

  async function keys() {
    if (vapid) return vapid;
    const env = cfg.push || {};
    if (env.publicKey && env.privateKey) return (vapid = { publicKey: env.publicKey, privateKey: env.privateKey, source: 'env' });
    let row = await db.get('SELECT public_key, private_key FROM push_vapid WHERE id = 1');
    if (!row) {
      const k = webpush.generateVAPIDKeys();
      try { await db.run('INSERT INTO push_vapid (id, public_key, private_key, created_at) VALUES (1, ?, ?, ?)', [k.publicKey, k.privateKey, nowIso()]); } catch { /* гонка двух процессов */ }
      row = await db.get('SELECT public_key, private_key FROM push_vapid WHERE id = 1');
    }
    return (vapid = { publicKey: row.public_key, privateKey: row.private_key, source: 'db' });
  }
  const subject = () => cfg.push?.subject || 'mailto:admin@gamevault.example';
  const hostsExtra = () => (cfg.push?.extraHosts || []);

  async function subscribe(user, sessionId, b, ua) {
    const sub = b?.subscription || b;
    const endpoint = String(sub?.endpoint || '');
    if (endpoint.length > 1000 || !endpointAllowed(endpoint, hostsExtra())) throw Object.assign(new Error('Неподдерживаемый адрес push-сервиса.'), { status: 400 });
    if (!validKeys(sub.keys)) throw Object.assign(new Error('Некорректные ключи подписки.'), { status: 400 });
    const detail = DETAILS.includes(b?.detail) ? b.detail : 'full';
    const own = await db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ? AND endpoint <> ?', [user.id, endpoint]);
    if (own.n >= MAX_SUBS) throw Object.assign(new Error('Слишком много устройств с уведомлениями. Отключите ненужные.'), { status: 400 });
    await db.run(
      `INSERT INTO push_subscriptions (user_id, session_id, endpoint, p256dh, auth, detail, ua, created_at, fails)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh,
         auth = excluded.auth, detail = excluded.detail, ua = excluded.ua, fails = 0`,
      [user.id, sessionId ?? null, endpoint, sub.keys.p256dh, sub.keys.auth, detail, clip(ua, 120), nowIso()]
    );
    return { detail };
  }
  async function unsubscribe(userId, endpoint) {
    const r = await db.run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [userId, String(endpoint || '')]);
    return r.changes > 0;
  }
  async function status(userId, endpoint) {
    const row = await db.get('SELECT detail FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [userId, String(endpoint || '')]);
    return row ? { subscribed: true, detail: row.detail } : { subscribed: false };
  }

  /** Состав payload. Вынесен отдельно ради тестов. */
  function buildPayload({ rid, convId, mid, senderId, name, group, envelope, senderKey, detail, at, lang }) {
    const base = { v: 1, rid, lang: ['ru', 'uk', 'en'].includes(lang) ? lang : 'ru', convId, mid, senderId, at, name: detail === 'none' ? null : clip(name, 60), group: detail === 'none' ? null : clip(group, 60) || null };
    if (detail !== 'full' || !envelope || !senderKey) return JSON.stringify(base);
    const full = JSON.stringify({ ...base, env: envelope, sk: senderKey });
    return full.length <= PAYLOAD_LIMIT ? full : JSON.stringify(base); // слишком длинный конверт — без текста
  }

  /**
   * Вызывается после сохранения сообщения. Не блокирует ответ отправителю и никогда не бросает исключение.
   * Уведомляет только тех, кого нет в сети (у онлайн-пользователей уведомление показывает сама страница).
   */
  async function notifyMessage({ convId, senderId, mid, kind, prepared, members, createdAt, senderKeyId }) {
    try {
      if (kind !== 'm') return;
      const targets = members.filter((id) => id !== senderId && !hub.isOnline(id)).slice(0, MAX_FANOUT);
      if (!targets.length) return;
      const ph = targets.map(() => '?').join(',');
      const subs = await db.all(
        `SELECT s.id, s.user_id, s.endpoint, s.p256dh, s.auth, s.detail, u.lang FROM push_subscriptions s
         JOIN users u ON u.id = s.user_id AND u.status = 'active' AND u.presence_mode <> 'dnd'
         JOIN conversation_members m ON m.conversation_id = ? AND m.user_id = s.user_id AND m.muted = 0
         WHERE s.user_id IN (${ph})`,
        [convId, ...targets]
      );
      if (!subs.length) return;
      const conv = await db.get('SELECT kind, title FROM conversations WHERE id = ?', [convId]);
      const who = await db.get('SELECT display_name FROM users WHERE id = ?', [senderId]);
      const sk = senderKeyId ? await db.get('SELECT public_jwk FROM user_keys WHERE user_id = ? AND key_id = ?', [senderId, senderKeyId]) : null;
      const envOf = new Map(prepared.map((p) => [p.uid, p.text]));
      const k = await keys();
      await Promise.allSettled(subs.map(async (s) => {
        const payload = buildPayload({
          rid: s.user_id, convId, mid, senderId, at: createdAt, detail: s.detail, lang: s.lang,
          name: who?.display_name || 'GameVault', group: conv?.kind === 'group' ? conv.title : null,
          envelope: envOf.get(s.user_id) ? JSON.parse(envOf.get(s.user_id)) : null,
          senderKey: sk ? JSON.parse(sk.public_jwk) : null,
        });
        try {
          await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            TTL: 24 * 3600, urgency: 'high', topic: `c${convId}`.slice(0, 32),
            vapidDetails: { subject: subject(), publicKey: k.publicKey, privateKey: k.privateKey },
          });
          await db.run('UPDATE push_subscriptions SET last_ok_at = ?, fails = 0 WHERE id = ?', [nowIso(), s.id]);
        } catch (e) {
          const code = Number(e?.statusCode) || 0;
          if (code === 404 || code === 410) await db.run('DELETE FROM push_subscriptions WHERE id = ?', [s.id]); // подписка отозвана браузером
          else {
            await db.run('UPDATE push_subscriptions SET fails = fails + 1 WHERE id = ?', [s.id]);
            await db.run('DELETE FROM push_subscriptions WHERE id = ? AND fails >= 20', [s.id]);
            events?.log?.({ type: 'push_error', level: 'warning', userId: s.user_id, result: 'error', code: String(code || e?.code || 'PUSH_FAILED').slice(0, 40), summary: 'Не удалось отправить push-уведомление' });
          }
        }
      }));
    } catch (e) {
      events?.log?.({ type: 'push_error', level: 'warning', result: 'error', code: 'PUSH_INTERNAL', summary: 'Ошибка подсистемы push' });
    }
  }

  return { keys, publicKey: async () => (await keys()).publicKey, subscribe, unsubscribe, status, notifyMessage, buildPayload };
}
