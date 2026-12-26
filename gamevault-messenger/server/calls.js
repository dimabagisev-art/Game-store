import { nowIso } from './util.js';
import { memberIds } from './chat.js';
import { isBlockedEither } from './users.js';

/**
 * Серверный менеджер звонков (одно из исправлений версии 1.2.0).
 *
 * Раньше «занят» определял только клиент, а состояние звонка нигде не хранилось, поэтому:
 *  - входящий (ещё не принятый) звонок считался «разговором» и давал ложное «Абонент занят»;
 *  - при одновременном звонке друг другу оба видели «занят» и не узнавали, что им звонят;
 *  - после обрыва связи «занятость» могла зависнуть.
 *
 * Теперь сервер — единственный источник истины. Сигнальные данные (SDP/ICE) по-прежнему идут через E2EE-конверты
 * `sig` и сервером не читаются; здесь только открытый управляющий слой: кто, кому, какого типа и чем закончилось.
 * Состояние живёт в памяти одного процесса (как и хаб WebSocket); итоговые записи — в таблице call_history.
 *
 * Состояния: ringing → accepted → active → (завершён). Итоговые статусы:
 *   completed (состоялся), missed (нет ответа), declined (отклонён), cancelled (отменён вызывающим),
 *   busy (абонент занят), failed (соединение не установилось / оборвалось).
 */
export const CALL_STATUSES = ['completed', 'missed', 'declined', 'cancelled', 'busy', 'failed'];

/** Коды диагностики (CALLS 2.0). Клиент присылает их в call-failed; пользователю показываются понятные сообщения, а не коды. */
export const DIAG_CODES = [
  'MIC_PERMISSION_DENIED', 'CAMERA_PERMISSION_DENIED', 'DEVICE_NOT_FOUND', 'DEVICE_BUSY', 'NETWORK_ERROR', 'SIGNALING_ERROR',
  'ICE_CONNECTION_FAILED', 'CALL_TIMEOUT', 'CALL_REJECTED', 'UNSUPPORTED_BROWSER', 'MEDIA_ERROR', 'MIC_NOT_WORKING',
];

export function createCalls({ db, hub, cfg = {}, sanctions = null, events = null }) {
  const opt = {
    ringMs: cfg.calls?.ringMs ?? 45_000,       // сколько звонит вызов
    graceMs: cfg.calls?.graceMs ?? 20_000,     // сколько ждём возврата связи у участника разговора
    ringGraceMs: cfg.calls?.ringGraceMs ?? 8_000, // у вызывающего во время звонка
    connectMs: cfg.calls?.connectMs ?? 60_000, // принят, но медиа не соединилось
    maxMs: cfg.calls?.maxMs ?? 12 * 3600_000,  // потолок длительности (защита от «вечных» звонков)
    invitesPerMin: cfg.calls?.invitesPerMin ?? 12,
  };
  const calls = new Map();     // cid -> call
  const byUserCall = new Map(); // userId -> cid (не более одного живого звонка на пользователя)
  const inviteLog = new Map(); // userId -> [timestamps]
  const timers = new Set();

  const live = (userId) => calls.get(byUserCall.get(userId));
  const peerOf = (c, uid) => (c.callerId === uid ? c.calleeId : c.callerId);
  const clean = (c) => ({ cid: c.cid, convId: c.convId, callerId: c.callerId, calleeId: c.calleeId, kind: c.kind, state: c.state, startedAt: c.startedAt, answeredAt: c.answeredAt, connectedAt: c.connectedAt });

  function setTimer(c, name, ms, fn) {
    clearTimer(c, name);
    const t = setTimeout(() => { c.timers.delete(name); fn().catch((e) => console.error('[calls] timer', name, e.message)); }, ms);
    t.unref?.();
    c.timers.set(name, t);
    timers.add(t);
  }
  function clearTimer(c, name) {
    const t = c.timers.get(name);
    if (t) { clearTimeout(t); timers.delete(t); c.timers.delete(name); }
  }

  const entryShape = (r) => ({
    id: r.id, cid: r.cid, convId: r.conversation_id, callerId: r.caller_id, calleeId: r.callee_id, kind: r.kind, status: r.status,
    startedAt: r.started_at, answeredAt: r.answered_at, endedAt: r.ended_at, duration: Number(r.duration_sec) || 0, reason: r.end_reason,
  });

  /** Записать итог в историю (идемпотентно по cid) и разослать участникам. */
  async function record(c, status, reason, { only = null } = {}) {
    const ended = Date.now();
    const duration = c.connectedAt && status === 'completed' ? Math.max(0, Math.round((ended - c.connectedAt) / 1000)) : 0;
    const connectMs = c.connectedAt && c.answeredAt ? Math.max(0, c.connectedAt - c.answeredAt) : null;
    const row = await db.get(
      `INSERT INTO call_history (cid, conversation_id, caller_id, callee_id, kind, status, started_at, answered_at, ended_at, duration_sec, end_reason, connect_ms, fail_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (cid) DO NOTHING RETURNING *`,
      [c.cid, c.convId, c.callerId, c.calleeId, c.kind, status, new Date(c.startedAt).toISOString(), c.answeredAt ? new Date(c.answeredAt).toISOString() : null,
        new Date(ended).toISOString(), duration, reason || null, connectMs, c.diag || null]
    );
    if (!row) return null; // уже записан — повторной рассылки не делаем
    const entry = entryShape(row);
    // Журнал событий: только идентификаторы и коды, ни IP, ни содержимого
    events?.log({
      type: 'call_ended', level: status === 'failed' ? 'warning' : 'info', result: status === 'completed' ? 'ok' : status === 'failed' ? 'error' : 'fail',
      userId: c.callerId, code: c.diag || (status === 'failed' ? String(reason || 'failed').slice(0, 40) : null), refId: c.cid,
      summary: `${c.kind} ${status}${reason ? ` (${String(reason).slice(0, 30)})` : ''}, ${duration} с`,
    });
    // callee получает «пропущенный» в колокольчик, если не разговаривал
    if (['missed', 'cancelled', 'busy'].includes(status) && sanctions) {
      try { await sanctions.notice(c.calleeId, 'call_missed', { from: c.callerId, convId: c.convId, kind: c.kind, status, at: entry.startedAt }); } catch (e) { console.error('[calls] notice:', e.message); }
    }
    hub.emit(only || [c.callerId, c.calleeId], { t: 'call-ended', cid: c.cid, convId: c.convId, status, reason: reason || null, duration, entry });
    return entry;
  }

  /** Завершить живой звонок. Идемпотентно: второй вызов ничего не делает. */
  async function finish(c, status, reason) {
    if (!calls.delete(c.cid)) return null;
    for (const [n, t] of c.timers) { clearTimeout(t); timers.delete(t); c.timers.delete(n); }
    if (byUserCall.get(c.callerId) === c.cid) byUserCall.delete(c.callerId);
    if (byUserCall.get(c.calleeId) === c.cid) byUserCall.delete(c.calleeId);
    return record(c, status, reason);
  }

  const fail = (ws, cid, reason, extra = {}) => hub.send(ws, { t: 'call-fail', cid, reason, ...extra });

  async function recordAttempt(callerId, calleeId, convId, kind, cid, status, reason) {
    const c = { cid, convId, callerId, calleeId, kind, startedAt: Date.now(), answeredAt: null, connectedAt: null, timers: new Map() };
    // вызывающему результат уходит в ответе call-fail (с причиной), поэтому call-ended получает только вызываемый
    return record(c, status, reason, { only: [calleeId] });
  }

  // ---------- приглашение ----------
  hub.onClient('call-invite', async (ws, msg) => {
    const uid = ws.userId;
    const cid = String(msg.cid || '');
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(cid)) return;
    const convId = Number(msg.convId);
    const kind = msg.video ? 'video' : 'voice';
    if (calls.has(cid)) return; // повторная отправка той же команды

    // не более N приглашений в минуту
    const now = Date.now();
    const log = (inviteLog.get(uid) || []).filter((t) => now - t < 60_000);
    if (log.length >= opt.invitesPerMin) return fail(ws, cid, 'rate');
    log.push(now); inviteLog.set(uid, log);

    if (!Number.isInteger(convId)) return fail(ws, cid, 'forbidden');
    const conv = await db.get('SELECT kind FROM conversations WHERE id = ?', [convId]);
    const members = conv ? await memberIds(db, convId) : [];
    if (!conv || conv.kind !== 'dm' || !members.includes(uid) || members.length !== 2) return fail(ws, cid, 'forbidden');
    const to = members.find((id) => id !== uid);
    if (await isBlockedEither(db, uid, to)) return fail(ws, cid, 'forbidden');

    // повторная проверка после await: пока читали БД, мог появиться другой звонок
    if (calls.has(cid)) return;
    const mine = live(uid);
    if (mine) {
      // Если мне уже звонит этот же человек — это «встречный» звонок: просто принять его, а не создавать второй.
      if (mine.callerId === to && mine.state === 'ringing') return fail(ws, cid, 'glare', { other: mine.cid });
      return fail(ws, cid, 'self_busy', { other: mine.cid });
    }
    if (!hub.isOnline(to)) {
      const e = await recordAttempt(uid, to, convId, kind, cid, 'missed', 'offline');
      return fail(ws, cid, 'offline', { entry: e });
    }
    const theirs = live(to);
    if (theirs) {
      // Если он сам звонит мне и звонок ещё идёт — это одновременный вызов (glare): нужно принять его звонок.
      if (theirs.callerId === to && theirs.calleeId === uid && theirs.state === 'ringing') return fail(ws, cid, 'glare', { other: theirs.cid });
      const inTalk = theirs.state !== 'ringing';
      const e = await recordAttempt(uid, to, convId, kind, cid, 'busy', inTalk ? 'in_call' : 'busy_other');
      return fail(ws, cid, inTalk ? 'in_call' : 'busy_other', { entry: e });
    }
    if (calls.has(cid) || live(uid) || live(to)) return fail(ws, cid, 'busy_other'); // гонка двух одновременных приглашений

    const c = { cid, convId, callerId: uid, calleeId: to, kind, state: 'ringing', startedAt: now, answeredAt: null, connectedAt: null, timers: new Map() };
    calls.set(cid, c);
    byUserCall.set(uid, cid);
    byUserCall.set(to, cid);
    setTimer(c, 'ring', opt.ringMs, () => finish(c, 'missed', 'no_answer'));
    setTimer(c, 'max', opt.maxMs, () => finish(c, c.connectedAt ? 'completed' : 'failed', 'max_duration'));
    events?.log({ type: 'call_created', userId: uid, refId: cid, summary: `${kind} → пользователь ${to}` });
    hub.emit([uid], { t: 'call-ack', cid, convId, to, kind });
    hub.emit([to], { t: 'call-ring', cid, convId, from: uid, kind, at: c.startedAt });
  });

  const mineByCid = (ws, msg) => {
    const c = calls.get(String(msg.cid || ''));
    return c && (c.callerId === ws.userId || c.calleeId === ws.userId) ? c : null;
  };

  hub.onClient('call-accept', async (ws, msg) => {
    const c = mineByCid(ws, msg);
    if (!c || c.calleeId !== ws.userId || c.state !== 'ringing') return;
    c.state = 'accepted';
    c.answeredAt = Date.now();
    clearTimer(c, 'ring');
    setTimer(c, 'connect', opt.connectMs, () => finish(c, 'failed', 'connect_timeout'));
    hub.emit([c.callerId, c.calleeId], { t: 'call-state', cid: c.cid, state: 'accepted', by: ws.userId });
  });

  hub.onClient('call-reject', async (ws, msg) => {
    const c = mineByCid(ws, msg);
    if (!c || c.calleeId !== ws.userId || c.state !== 'ringing') return;
    // Вызываемый нажал «Принять», но не смог включить микрофон: для звонящего это не «отклонил», а «не получилось соединиться»
    if (DIAG_CODES.includes(msg.code)) {
      c.diag = msg.code;
      events?.log({ type: 'call_error', level: 'warning', result: 'fail', userId: ws.userId, code: msg.code, refId: c.cid, summary: `Ошибка звонка у вызываемого ${msg.code}` });
      return finish(c, 'failed', 'callee_media_error');
    }
    await finish(c, 'declined', 'declined');
  });

  hub.onClient('call-cancel', async (ws, msg) => {
    const c = mineByCid(ws, msg);
    if (!c || c.callerId !== ws.userId || c.state !== 'ringing') return;
    if (DIAG_CODES.includes(msg.code)) { c.diag = msg.code; events?.log({ type: 'call_error', level: 'warning', result: 'fail', userId: ws.userId, code: msg.code, refId: c.cid, summary: `Ошибка звонка ${msg.code}` }); }
    await finish(c, 'cancelled', DIAG_CODES.includes(msg.code) ? 'media_error' : 'cancelled');
  });

  hub.onClient('call-connected', async (ws, msg) => {
    const c = mineByCid(ws, msg);
    if (!c || c.state === 'ringing' || c.connectedAt) return;
    c.state = 'active';
    c.connectedAt = Date.now();
    clearTimer(c, 'connect');
    hub.emit([c.callerId, c.calleeId], { t: 'call-state', cid: c.cid, state: 'active', connectedAt: c.connectedAt });
  });

  hub.onClient('call-end', async (ws, msg) => {
    const c = mineByCid(ws, msg);
    if (!c) return;
    if (c.state === 'ringing') {
      if (c.callerId === ws.userId) return finish(c, 'cancelled', 'cancelled');
      return finish(c, 'declined', 'declined');
    }
    await finish(c, c.connectedAt ? 'completed' : 'failed', c.connectedAt ? 'hangup' : 'hangup_before_connect');
  });

  hub.onClient('call-failed', async (ws, msg) => {
    const c = mineByCid(ws, msg);
    if (!c || c.state === 'ringing') return;
    const code = DIAG_CODES.includes(msg.code) ? msg.code : null;
    c.diag = code;
    if (code) events?.log({ type: 'call_error', level: 'warning', result: 'fail', userId: ws.userId, code, refId: c.cid, summary: `Ошибка звонка ${code}` });
    await finish(c, c.connectedAt ? 'completed' : 'failed', String(msg.reason || 'media_failed').slice(0, 40));
  });

  // ---------- шлюз сигналов SDP/ICE: только внутри существующего звонка между этой парой ----------
  hub.setSigGate(async (ws, msg) => {
    const c = calls.get(String(msg.cid || ''));
    const to = Number(msg.to);
    if (!c || c.convId !== Number(msg.convId)) return 'no_call';
    if (!((c.callerId === ws.userId && c.calleeId === to) || (c.calleeId === ws.userId && c.callerId === to))) return 'no_call';
    return null;
  });

  // ---------- обрывы и возвращение связи ----------
  hub.onOfflineHook(async (userId, code) => {
    const c = live(userId);
    if (!c) return;
    if (code === 4001) return finish(c, c.connectedAt ? 'completed' : c.state === 'ringing' ? (c.callerId === userId ? 'cancelled' : 'missed') : 'failed', 'logout');
    if (c.state === 'ringing') {
      if (c.callerId === userId) setTimer(c, `off${userId}`, opt.ringGraceMs, () => finish(c, 'cancelled', 'caller_offline'));
      return; // у вызываемого «зазвонит» снова после возвращения, либо истечёт таймер звонка
    }
    setTimer(c, `off${userId}`, opt.graceMs, () => finish(c, c.connectedAt ? 'completed' : 'failed', 'connection_lost'));
  });

  hub.onConnectHook(async (ws, user) => {
    const c = live(user.id);
    if (c) clearTimer(c, `off${user.id}`);
    hub.send(ws, { t: 'call-sync', call: c ? { ...clean(c), peerId: peerOf(c, user.id), role: c.callerId === user.id ? 'caller' : 'callee' } : null });
    if (c && c.state === 'ringing' && c.calleeId === user.id) hub.emit([c.callerId], { t: 'call-need-offer', cid: c.cid });
  });

  /** Принудительно завершить все звонки пользователя (выход из аккаунта, блокировка, удаление). */
  async function endAllFor(userId, reason = 'logout') {
    const c = live(userId);
    if (!c) return;
    await finish(c, c.connectedAt ? 'completed' : c.state === 'ringing' ? (c.callerId === userId ? 'cancelled' : 'declined') : 'failed', reason);
  }

  // страховка: если по какой-то причине таймер потерян, раз в 15 секунд вычищаем «зависшие» звонки
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const c of [...calls.values()]) {
      if (c.state === 'ringing' && now - c.startedAt > opt.ringMs + 15_000) finish(c, 'missed', 'sweep').catch(() => {});
      else if (c.state === 'accepted' && now - c.answeredAt > opt.connectMs + 15_000) finish(c, 'failed', 'sweep').catch(() => {});
      else if (now - c.startedAt > opt.maxMs + 60_000) finish(c, c.connectedAt ? 'completed' : 'failed', 'sweep').catch(() => {});
      else if (c.state !== 'ringing' && !hub.isOnline(c.callerId) && !hub.isOnline(c.calleeId)) finish(c, c.connectedAt ? 'completed' : 'failed', 'both_offline').catch(() => {});
    }
  }, 15_000);
  sweeper.unref?.();
  hub.onCloseHook(() => { clearInterval(sweeper); for (const t of timers) clearTimeout(t); timers.clear(); });

  const isBusy = (userId) => !!live(userId);
  const statusOf = (userId) => { const c = live(userId); return c ? { state: c.state, cid: c.cid } : null; };

  const live_ = () => { let ringing = 0; let active = 0; for (const c of calls.values()) { if (c.state === 'ringing') ringing++; else active++; } return { ringing, active, total: calls.size }; };
  const suspend = () => Promise.allSettled([...calls.values()].map(c=>endAllFor(c.callerId,'maintenance')));
  return { suspend, endAllFor, isBusy, statusOf, entryShape, activeCount: () => calls.size, liveStats: live_, opt };
}
