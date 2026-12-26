import { keysFor } from './access.js';
import { isStaff } from './rbac.js';
import { locked } from './control.js';
import { WebSocketServer } from 'ws';
import { nowIso } from './util.js';
import { memberIds, sharedAudience } from './chat.js';
import { isBlockedEither } from './users.js';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Хаб WebSocket: хранит подключения, рассылает события, ведёт присутствие и доставку.
 * Хаб работает в памяти одного процесса (подходит для одного экземпляра сервера, как на Render Free/Starter).
 * Для нескольких экземпляров потребуется общая шина (например, Postgres LISTEN/NOTIFY или Redis).
 */
export function createHub({ db, cfg, sessions }) {
  const byUser = new Map(); // userId -> Set<ws>
  const handlers = new Map(); // тип клиентского сообщения -> async (ws, msg)
  const connectHooks = []; // async (ws, user) при каждом новом соединении
  const offlineHooks = []; // async (userId, code) когда у пользователя закрылось последнее соединение
  let sigGate = null; // async (ws, msg) => null | 'причина' — допускает ли сервер этот сигнал звонка
  let wss = null;
  let heartbeat = null;
  let closed = false;
  let clientIp=req=>req.socket.remoteAddress;

  const isOnline = (id) => (byUser.get(id)?.size || 0) > 0;

  function emit(userIds, event) {
    const data = JSON.stringify(event);
    for (const id of new Set(userIds)) {
      const set = byUser.get(id);
      if (!set) continue;
      for (const ws of set) if (ws.readyState === 1) ws.send(data);
    }
  }

  function disconnectWhere(pred, code = 4001) {
    for (const set of byUser.values()) for (const ws of set) if (pred(ws)) ws.close(code, 'session ended');
  }
  const disconnectUser = (userId) => disconnectWhere((ws) => ws.userId === userId);
  const disconnectSession = (sid) => disconnectWhere((ws) => ws.sessionId === sid);

  async function presenceChanged(userId) {
    emit(await sharedAudience(db, userId), { t: 'presence', id: userId });
  }

  /** Отметить сообщения доставленными и сообщить отправителям. */
  async function markDelivered(convId, userId, upTo) {
    const { changes } = await db.run(
      'UPDATE conversation_members SET delivered_seq = ? WHERE conversation_id = ? AND user_id = ? AND delivered_seq < ?',
      [upTo, convId, userId, upTo]
    );
    if (changes) {
      const others = (await memberIds(db, convId)).filter((id) => id !== userId);
      emit(others, { t: 'receipt', convId, userId, deliveredSeq: upTo });
    }
  }

  async function deliverBacklog(userId) {
    const rows = await db.all(
      `SELECT m.conversation_id AS cid, c.last_seq AS last_seq FROM conversation_members m
         JOIN conversations c ON c.id = m.conversation_id
        WHERE m.user_id = ? AND m.delivered_seq < c.last_seq`,
      [userId]
    );
    for (const r of rows) await markDelivered(r.cid, userId, r.last_seq);
  }

  // журнал системных событий подключается позже (hub создаётся раньше него)
  let logger = null;
  const setLogger = (fn) => { logger = fn; };
  const wsCount = () => { let n = 0; for (const set of byUser.values()) n += set.size; return n; };

  function onClient(type, fn) {
    handlers.set(type, fn);
  }

  const send = (ws, obj) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  };

  function attach(server) {
    wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

    server.on('upgrade', async (req, socket, head) => {
      const reject = (code, text) => {
        if (code !== 404) logger?.({ type: 'ws_unauthorized', level: 'warning', result: 'denied', code: String(code), ip: req.socket?.remoteAddress, summary: `WebSocket: отказ ${code}` });
        socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
      };
      try {
        const url = new URL(req.url, 'http://x');
        if (url.pathname !== '/ws') return reject(404, 'Not Found');
        // Защита от подмены источника (cross-site WebSocket hijacking): Origin должен совпадать с адресом сайта
        const origin = req.headers.origin;
        if (!origin) return reject(403, 'Forbidden');
        let allowed = false;
        try {
          const o = new URL(origin).host;
          allowed = o === req.headers.host || (cfg.siteUrl && o === new URL(cfg.siteUrl).host);
        } catch { /* некорректный Origin */ }
        if (!allowed) return reject(403, 'Forbidden');

        if(await locked(db)) return reject(503,'Unavailable');
        const cookies=parseCookies(req.headers.cookie);
        const keys=keysFor(cfg,clientIp(req),cookies);
        const user=await sessions.userFromToken(cookies[cfg.session.cookieName],keys);
        if (!user) return reject(401, 'Unauthorized');

        if(await locked(db)) return reject(503,'Unavailable');
        wss.handleUpgrade(req, socket, head, (ws) => onConnect(ws, user,keys));
      } catch (e) {
        console.error('[ws] ошибка подключения:', e.message);
        reject(500, 'Server Error');
      }
    });

    heartbeat = setInterval(() => {
      for (const set of byUser.values()) {
        for (const ws of set) {
          if (!ws.alive) { ws.terminate(); continue; }
          ws.alive = false;
          try { ws.ping(); } catch { /* закрыто */ }
        }
      }
    }, 30_000);
    heartbeat.unref();
  }

  async function onConnect(ws, user,keys) {
    ws.accessKeys=isStaff(user.role)?[]:Object.values(keys).filter(Boolean);
    ws.userId = user.id;
    ws.sessionId = user.session_id;
    ws.alive = true;
    ws.bucket = { n: 0, at: Date.now() };
    let set = byUser.get(user.id);
    const first = !set || set.size === 0;
    if (!set) byUser.set(user.id, (set = new Set()));
    set.add(ws);

    ws.on('pong', () => (ws.alive = true));
    ws.on('message', async (raw) => {
      // не более 200 сообщений за 10 секунд на одно соединение (ICE-кандидаты звонков приходят пачками)
      const now = Date.now();
      if (now - ws.bucket.at > 10_000) ws.bucket = { n: 0, at: now };
      if (++ws.bucket.n > 200) return ws.close(1008, 'rate limit');
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;
      if (ws.readyState!==1) return;
      if (msg.t === 'ping') return send(ws, { t: 'pong' });
      const h = handlers.get(msg.t);
      if (!h) return;
      try {
        await h(ws, msg);
      } catch (e) {
        console.error('[ws] ошибка обработчика', msg.t, e.message);
        logger?.({ type: 'ws_error', level: 'error', result: 'error', userId: ws.userId, code: String(msg.t).slice(0, 32), summary: e.message });
      }
    });
    ws.on('close', async (code) => {
      set.delete(ws);
      if (closed) return;
      if (set.size === 0) {
        if (byUser.get(user.id) === set) byUser.delete(user.id);
        try {
          await db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', [nowIso(), user.id]);
          await presenceChanged(user.id);
        } catch (e) { console.error('[ws] close:', e.message); }
        for (const h of offlineHooks) { try { await h(user.id, code); } catch (e) { console.error('[ws] offline hook:', e.message); } }
      }
    });
    ws.on('error', () => {});

    send(ws, { t: 'hello', userId: user.id });
    try {
      await db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', [nowIso(), user.id]);
      if (first) await presenceChanged(user.id);
      await deliverBacklog(user.id);
    } catch (e) {
      console.error('[ws] connect:', e.message);
    }
    for (const h of connectHooks) { try { await h(ws, user); } catch (e) { console.error('[ws] connect hook:', e.message); } }
  }

  const closeHooks = [];
  async function close() {
    closed = true;
    for (const h of closeHooks) { try { h(); } catch { /* ignore */ } }
    clearInterval(heartbeat);
    for (const set of byUser.values()) for (const ws of set) ws.terminate();
    wss?.close();
  }

  // ---------- «Печатает…» ----------
  const lastTyping = new WeakMap();
  onClient('typing', async (ws, msg) => {
    const convId = Number(msg.convId);
    if (!Number.isInteger(convId)) return;
    const key = `${convId}`;
    const map = lastTyping.get(ws) || new Map();
    lastTyping.set(ws, map);
    if (msg.on !== false && Date.now() - (map.get(key) || 0) < 700) return;
    map.set(key, Date.now());
    const members = await memberIds(db, convId);
    if (!members.includes(ws.userId)) return;
    emit(members.filter((id) => id !== ws.userId), { t: 'typing', convId, userId: ws.userId, on: msg.on !== false });
  });

  // ---------- Сигнализация звонков ----------
  // Сервер лишь пересылает зашифрованный (E2EE) конверт между двумя участниками личного чата и ничего не хранит.
  // Внутри конверта — SDP с отпечатками DTLS, поэтому подменить медиа-ключи сервер не может.
  onClient('sig', async (ws, msg) => {
    const convId = Number(msg.convId), to = Number(msg.to);
    const fail = (reason) => send(ws, { t: 'sig-fail', cid: String(msg.cid || '').slice(0, 40), reason });
    if (!Number.isInteger(convId) || !Number.isInteger(to) || to === ws.userId) return;
    if (!msg.env || typeof msg.env !== 'object' || JSON.stringify(msg.env).length > 24_000 || typeof msg.mid !== 'string' || msg.mid.length > 64) return;
    const conv = await db.get('SELECT kind FROM conversations WHERE id = ?', [convId]);
    const members = conv ? await memberIds(db, convId) : [];
    if (!conv || conv.kind !== 'dm' || !members.includes(ws.userId) || !members.includes(to)) return fail('forbidden');
    if (await isBlockedEither(db, ws.userId, to)) return fail('forbidden');
    if (!isOnline(to)) return fail('offline');
    if (sigGate) { const why = await sigGate(ws, msg); if (why) return fail(why); }
    emit([to], { t: 'sig', convId, from: ws.userId, mid: msg.mid, cid: String(msg.cid || '').slice(0, 40), env: msg.env });
  });

  const onConnectHook = (fn) => connectHooks.push(fn);
  const onOfflineHook = (fn) => offlineHooks.push(fn);
  const onCloseHook = (fn) => closeHooks.push(fn);
  const setSigGate = (fn) => { sigGate = fn; };

  return { setClientIp:fn=>{clientIp=fn;},disconnectLinked:tags=>disconnectWhere(ws=>ws.accessKeys?.some(k=>tags.has(k))), suspend:()=>disconnectWhere(()=>true,4012), onCloseHook, onConnectHook, onOfflineHook, setSigGate, attach, emit, isOnline, presenceChanged, disconnectUser, disconnectSession, markDelivered, deliverBacklog, onClient, send, close, byUser, setLogger, wsCount };
}
