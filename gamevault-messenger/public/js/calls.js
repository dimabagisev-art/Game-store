// Аудио- и видеозвонки 1-на-1 на WebRTC.
//
// Версия 1.2.0. Управляющий слой (кто звонит, принял ли, занят ли, чем закончилось) теперь ведёт СЕРВЕР
// (server/calls.js): он единственный знает, кто реально разговаривает. Клиент только показывает состояние
// и отправляет команды call-invite / call-accept / call-reject / call-cancel / call-end / call-connected.
// Сигнализация WebRTC (SDP/ICE) по-прежнему идёт в E2EE-конвертах через WebSocket `sig`: сервер её не читает.
// Медиа шифруется самим WebRTC (DTLS-SRTP), отпечатки DTLS лежат в зашифрованном SDP — сервер не может подменить ключи.
// Без TURN-сервера звонок за строгим NAT может не соединиться (см. документацию).
import { h, clear, icon, avatar, toast } from './ui.js';
import { t } from './i18n.js';
import { S, prefs } from './state.js';
import * as C from './core.js';
import { sfx } from './sounds.js';
import { addCall } from './timeline.js';
import { CallError, preflight, acquireMedia, showCallError, firstCallPrimer, describe, supportIssue, detectEnv, listDevices } from './call-diag.js';

const newCid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()).replaceAll('-', '').slice(0, 32);

export function createCalls() {
  let cur = null;
  let wantAccept = null;       // cid встречного звонка, который нужно принять автоматически (одновременный вызов)
  let lastStart = 0;
  let starting = false;
  const earlySig = new Map();  // cid -> оффер, пришедший раньше «входящего»
  const baseTitle = document.title;

  const wsSend = (o) => { if (S.ws?.readyState === 1) { S.ws.send(JSON.stringify(o)); return true; } return false; };

  /** Сигнал WebRTC в зашифрованном конверте. store=true — запомнить для повторной отправки (потеря связи у собеседника). */
  const send = async (op, data = {}, store = true) => {
    if (!cur) return;
    const { convId, peerId, cid } = cur; // фиксируем заранее: пока шифруется сигнал, cur может обнулиться
    if (store && (op === 'offer' || op === 'ice')) cur.sent.push({ op, data });
    const conv = S.convs.get(convId);
    const { mid, env } = await S.messenger.sealSignal(conv, peerId, { op, cid, ...data });
    wsSend({ t: 'sig', convId, to: peerId, mid, env, cid });
  };
  const trySend = (op, data, store) => send(op, data, store).catch(() => {});

  // ---------- интерфейс ----------
  function ui() {
    const peer = C.peerOf(S.convs.get(cur.convId)) || { displayName: '?' };
    const remote = h('video', { class: 'remote', autoplay: true, playsinline: true });
    const local = h('video', { class: 'local', autoplay: true, playsinline: true, muted: true, hidden: true });
    const status = h('div', { class: 'hint cstatus', 'aria-live': 'polite' });
    const eq = h('div', { class: 'eq', 'aria-hidden': 'true' }, [0, 1, 2, 3, 4].map((i) => h('i', { style: `animation-delay:${i * 0.12}s` })));
    const av = h('div', { class: 'cav' }, h('span', { class: 'ring r1' }), h('span', { class: 'ring r2' }), h('span', { class: 'ring r3' }), avatar(peer, { size: 'lg' }));
    const micB = h('div', { class: 'cmic', hidden: true, 'aria-live': 'polite' });
    const lvl = h('div', { class: 'clvl', 'aria-hidden': 'true' }, h('i'));
    const net = h('div', { class: 'cnet hint', 'aria-live': 'off' });
    const info = h('div', { class: 'cinfo' }, h('div', { class: 'cwrap' }, av, h('div', { class: 'name', text: peer.displayName }), status, micB, eq, lvl, net));
    const ctl = h('div', { class: 'ctl' });
    const el = h('div', { class: 'call enter', role: 'dialog', 'aria-label': t('Звонок') }, remote, local, info, ctl);
    document.body.append(el);
    cur.ui = { el, remote, local, status, ctl, info, mic: micB, lvl, net };
    return cur.ui;
  }
  const setStatus = (s) => { if (cur?.ui) cur.ui.status.textContent = s; };
  const setPhase = (p) => { if (!cur) return; cur.phase = p; if (cur.ui) cur.ui.el.dataset.phase = p; };
  const btn = (name, label, cls, fn) => h('button', { type: 'button', class: cls, title: label, 'aria-label': label, onclick: fn }, icon(name, ''));

  function controls(incoming) {
    const { ctl } = cur.ui;
    clear(ctl);
    if (incoming) {
      ctl.append(btn('hangup', t('Отклонить'), 'end', hangup), btn(cur.video ? 'video' : 'phone', t('Принять'), 'acc wiggle', accept));
      return;
    }
    const mic = btn(cur.muted ? 'micoff' : 'mic', cur.muted ? t('Включить микрофон') : t('Выключить микрофон'), cur.muted ? 'off' : '', () => {
      if (!cur?.local) return;
      const on = !cur.local.getAudioTracks().every((x) => x.enabled);
      cur.local.getAudioTracks().forEach((x) => (x.enabled = on));
      cur.muted = !on; mic.classList.toggle('off', !on); mic.setAttribute('aria-pressed', String(!on));
      mic.replaceChildren(icon(on ? 'mic' : 'micoff', ''));
      mic.title = mic.ariaLabel = on ? t('Выключить микрофон') : t('Включить микрофон');
      micBadge();
    });
    mic.setAttribute('aria-pressed', String(!!cur.muted));
    ctl.append(mic);
    if (cur.video) {
      const cam = btn(cur.camOff ? 'camoff' : 'video', t('Камера'), cur.camOff ? 'off' : '', () => {
        if (!cur?.local) return;
        const on = !cur.local.getVideoTracks().every((x) => x.enabled);
        cur.local.getVideoTracks().forEach((x) => (x.enabled = on));
        cur.camOff = !on; cam.classList.toggle('off', !on); cam.replaceChildren(icon(on ? 'video' : 'camoff', ''));
      });
      ctl.append(cam);
      if (cur.canFlip) ctl.append(btn('flip', t('Переключить камеру'), '', flipCamera));
    }
    if (navigator.mediaDevices?.getDisplayMedia && cur.video) ctl.append(btn('screen', t('Показать экран'), '', shareScreen));
    ctl.append(btn('hangup', cur.phase === 'dialing' || cur.phase === 'ringing-out' ? t('Отменить') : t('Завершить'), 'end', hangup));
  }

  /** Индикатор состояния микрофона: подпись «Микрофон выключен» и уровень голоса (только на нашем устройстве). */
  function micBadge() {
    if (!cur?.ui) return;
    cur.ui.mic.hidden = !cur.muted;
    cur.ui.mic.textContent = cur.muted ? t('Микрофон выключен') : '';
    cur.ui.el.classList.toggle('muted', !!cur.muted);
  }
  function startMeter() {
    const c = cur;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !c?.local || c.meter) return;
      const ctx = new AC(); const an = ctx.createAnalyser(); an.fftSize = 256;
      ctx.createMediaStreamSource(c.local).connect(an);
      const buf = new Uint8Array(an.frequencyBinCount);
      const tickMeter = () => {
        if (cur !== c || !c.meter) return;
        an.getByteTimeDomainData(buf);
        let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128));
        const lvl = c.muted ? 0 : Math.min(1, m / 60);
        c.ui.lvl.style.setProperty('--lvl', lvl.toFixed(2));
        c.meter.raf = requestAnimationFrame(tickMeter);
      };
      c.meter = { ctx, raf: requestAnimationFrame(tickMeter) };
    } catch { /* индикатор — удобство, а не необходимость */ }
  }
  function stopMeter(c) {
    if (!c.meter) return;
    cancelAnimationFrame(c.meter.raf);
    try { c.meter.ctx.close(); } catch { /* */ }
    c.meter = null;
  }
  /** Переключение фронтальной/основной камеры без обрыва звонка. */
  async function flipCamera() {
    const c = cur;
    if (!c?.pc || !c.local || c.flipping) return;
    c.flipping = true;
    try {
      const next = c.facing === 'environment' ? 'user' : 'environment';
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: next }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      const nt = st.getVideoTracks()[0];
      if (cur !== c) { st.getTracks().forEach((x) => x.stop()); return; }
      const sender = c.pc.getSenders().find((x) => x.track?.kind === 'video');
      if (sender) await sender.replaceTrack(nt);
      c.local.getVideoTracks().forEach((x) => { c.local.removeTrack(x); x.stop(); });
      c.local.addTrack(nt); nt.enabled = !c.camOff;
      c.ui.local.srcObject = c.local; c.facing = next;
    } catch { toast(t('Не удалось переключить камеру'), { error: true }); }
    finally { c.flipping = false; }
  }

  // ---------- завершение ----------
  /** Убрать звонок с экрана. sound: 'end' | 'busy' | 'error' | null. */
  function finish(msg, { sound = 'end', error = false } = {}) {
    if (!cur) return;
    const c = cur; cur = null;
    clearTimeout(c.safety); clearTimeout(c.timer); clearTimeout(c.disc); clearTimeout(c.connTimer); clearTimeout(c.ackTimer); clearTimeout(c.restartT); clearInterval(c.statsT);
    stopMeter(c);
    sfx.stopAll();
    if (sound) sfx.play(sound);
    c.local?.getTracks().forEach((x) => x.stop());
    try { c.pc?.close(); } catch { /* */ }
    if (c.ui) { c.ui.el.classList.add('leaving'); setTimeout(() => c.ui.el.remove(), 260); }
    document.title = baseTitle;
    if (msg) toast(msg, { error });
    // возвращаемся в чат с этим собеседником, чтобы пользователь увидел запись звонка в истории
    const want = `#/c/${c.convId}`;
    if (c.convId && c.phase !== 'incoming' && !location.hash.startsWith(want)) { try { location.hash = want; } catch { /* */ } }
  }

  /** Пользователь нажал красную кнопку. Команда уходит на сервер, он разошлёт итог обеим сторонам. */
  function hangup() {
    if (!cur) return;
    const { phase, role, cid } = cur;
    if (phase === 'incoming') wsSend({ t: 'call-reject', cid });
    else if (role === 'caller' && (phase === 'dialing' || phase === 'ringing-out')) wsSend({ t: 'call-cancel', cid });
    else wsSend({ t: 'call-end', cid });
    finish(null, { sound: 'end' });
  }

  // ---------- медиа и соединение ----------
  /** Получить микрофон/камеру (вызывать только из обработчика действия пользователя). Видео без камеры — звонок продолжается как аудио. */
  async function media(video) {
    const m = await acquireMedia(video, { facingMode: cur?.facing });
    if (cur && video && !m.video) { cur.video = false; toast(describe(m.cameraIssue || 'CAMERA_PERMISSION_DENIED', 'camera').text.replace(/\. Звонок будет без видео$/, '') + '. ' + t('Звонок будет без видео')); }
    return m.stream;
  }
  /** Ошибка включения устройств: вызов закрывается, пользователь видит понятное окно, а не «Ошибка звонка». */
  function mediaFailed(e, retry) {
    const err = e instanceof CallError ? e : new CallError('MEDIA_ERROR', 'mic', e);
    finish(null, { sound: 'error' });
    showCallError(err.code, { device: err.device, onRetryOk: retry });
    return err.code;
  }
  function connFailed() {
    if (!cur) return;
    const wasUp = !!cur.t0, cid = cur.cid;
    const code = navigator.onLine ? 'ICE_CONNECTION_FAILED' : 'NETWORK_ERROR';
    wsSend({ t: 'call-failed', cid, reason: wasUp ? 'media_lost' : 'media_failed', code });
    finish(wasUp ? t('Соединение потеряно') : S.config.hasTurn || code === 'NETWORK_ERROR' ? describe(code).text : t('Не удалось соединиться: возможно, нужен TURN-сервер (у вас или у собеседника строгий NAT)'), { sound: 'error', error: true });
  }
  function makePc() {
    const pc = new RTCPeerConnection({ iceServers: S.config.iceServers || [] });
    const c = cur;
    c.pc = pc;
    pc.onicecandidate = (e) => { if (e.candidate && cur === c) trySend('ice', { candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      if (cur !== c) return;
      c.remote ||= new MediaStream();
      c.remote.addTrack(e.track);
      c.ui.remote.srcObject = c.remote;
      c.ui.remote.play?.().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (cur !== c) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        clearTimeout(c.disc); clearTimeout(c.connTimer);
        clearTimeout(c.restartT); c.restarts = 0;
        if (!c.t0) {
          c.t0 = Date.now(); setPhase('active'); wsSend({ t: 'call-connected', cid: c.cid });
          sfx.stopAll(); sfx.play('connect'); tick();
          c.ui.info.style.opacity = c.video ? '0' : '1'; controls(false); startMeter(); startStats();
        } else { setStatus(''); tick(); toast(t('Соединение восстановлено')); }
      } else if (st === 'disconnected') {
        setStatus(t('Связь нестабильна. Пытаемся восстановить…'));
        scheduleRestart(c, 2_000);
        clearTimeout(c.disc); c.disc = setTimeout(() => { if (cur === c && pc.connectionState !== 'connected') connFailed(); }, 25_000);
      } else if (st === 'failed') { if (c.restarts < 2) scheduleRestart(c, 0); else connFailed(); }
    };
    return pc;
  }
  /** Повторное подключение после потери сети: ICE-рестарт делает звонящий (новый оффер с iceRestart), вызываемый отвечает. */
  function scheduleRestart(c, delay) {
    clearTimeout(c.restartT);
    c.restartT = setTimeout(async () => {
      if (cur !== c || !c.pc || c.pc.connectionState === 'connected' || c.restarting) return;
      c.restarts = (c.restarts || 0) + 1; c.restarting = true;
      try {
        if (c.role === 'caller') {
          c.pc.restartIce?.();
          const offer = await c.pc.createOffer({ iceRestart: true });
          await c.pc.setLocalDescription(offer);
          await send('offer', { sdp: offer.sdp, video: c.video, restart: true }, false);
        } else c.pc.restartIce?.(); // вызываемый ждёт новый оффер от звонящего
      } catch { /* попытка не удалась — сработает таймер connFailed */ }
      finally { c.restarting = false; }
    }, delay);
  }
  window.addEventListener('online', () => { if (cur?.pc && cur.pc.connectionState !== 'connected') { setStatus(t('Сеть вернулась, восстанавливаем соединение…')); scheduleRestart(cur, 300); } });
  window.addEventListener('offline', () => { if (cur?.pc) setStatus(t('Нет интернета. Ждём возвращения сети…')); });

  /** Простой показатель качества связи по RTT и потерям (раз в 3 секунды; без записи данных). */
  function startStats() {
    const c = cur;
    clearInterval(c.statsT);
    c.statsT = setInterval(async () => {
      if (cur !== c || !c.pc || c.pc.connectionState !== 'connected') return;
      try {
        const rep = await c.pc.getStats();
        let rtt = null; let lost = 0; let recv = 0;
        rep.forEach((x) => {
          if (x.type === 'candidate-pair' && x.state === 'succeeded' && x.nominated && x.currentRoundTripTime != null) rtt = x.currentRoundTripTime * 1000;
          if (x.type === 'inbound-rtp' && !x.isRemote) { lost += x.packetsLost || 0; recv += x.packetsReceived || 0; }
        });
        const loss = recv + lost > 0 ? lost / (recv + lost) : 0;
        const q = rtt == null ? null : rtt < 150 && loss < 0.03 ? 'good' : rtt < 400 && loss < 0.1 ? 'fair' : 'poor';
        c.ui.net.dataset.q = q || '';
        c.ui.net.textContent = q === 'good' ? t('Связь: хорошая') : q === 'fair' ? t('Связь: средняя') : q === 'poor' ? t('Связь: слабая') : '';
      } catch { /* */ }
    }, 3000);
  }

  function tick() {
    if (!cur?.t0) return;
    clearTimeout(cur.timer);
    const s = Math.floor((Date.now() - cur.t0) / 1000);
    if (cur.pc?.connectionState === 'connected') setStatus(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    cur.timer = setTimeout(tick, 1000);
  }
  function attachLocal() {
    cur.ui.local.srcObject = cur.local;
    cur.ui.local.hidden = !cur.local.getVideoTracks().length;
    for (const tr of cur.local.getTracks()) cur.pc.addTrack(tr, cur.local);
  }
  async function flushIce() {
    for (const cand of cur.pendingIce.splice(0)) await cur.pc.addIceCandidate(cand).catch(() => {});
  }
  /** Если связь у нас пропадёт на время, страховочный таймер не даст звонку висеть бесконечно. */
  const armSafety = (ms) => { clearTimeout(cur.safety); const c = cur; c.safety = setTimeout(() => { if (cur === c && !c.t0) { wsSend({ t: 'call-end', cid: c.cid }); finish(t('Не удалось установить соединение'), { sound: 'error', error: true }); } }, ms); };

  /** Пока мы проверяли устройства, этот же человек начал звонить нам — принимаем его звонок (встречный вызов, без «занято»). */
  function simulIncoming(peer) { if (cur && cur.phase === 'incoming' && cur.peerId === peer.id) return accept(); }

  // ---------- исходящий ----------
  async function start(convId, video) {
    const now = Date.now();
    if (now - lastStart < 900) return; // защита от двойного нажатия
    lastStart = now;
    const conv = S.convs.get(convId);
    const peer = C.peerOf(conv);
    if (!peer || peer.deleted || peer.isBlocked) return;
    if (cur) {
      // мне уже звонит этот человек (в т.ч. «одновременный вызов») — принять, а не создавать второй звонок
      if (cur.phase === 'incoming' && cur.peerId === peer.id) return accept();
      toast(cur.phase === 'incoming' ? t('Вам уже звонят') : t('Вы уже в звонке'));
      return;
    }
    const sup = supportIssue();
    if (sup) { showCallError(sup); return; }
    if (!S.wsUp) { showCallError('SIGNALING_ERROR'); return; }
    sfx.unlock();
    // проверка разрешений и устройств БЕЗ включения микрофона; при явном запрете сразу объясняем, что делать
    starting = true;
    let pf;
    try { pf = await preflight(video); } finally { starting = false; }
    if (cur) return simulIncoming(peer);
    if (!pf.ok) { showCallError(pf.code, { device: pf.device, onRetryOk: () => start(convId, video) }); return; }
    if (pf.mic !== 'granted') { const go = await firstCallPrimer('mic'); if (!go) return; if (cur) return simulIncoming(peer); } // короткая подсказка перед первым запросом доступа
    const env = detectEnv();
    const dev = await listDevices();
    if (cur) return simulIncoming(peer);
    cur = { cid: newCid(), convId, peerId: peer.id, video, pendingIce: [], sent: [], role: 'caller', phase: 'dialing', canFlip: !!video && (env.mobile || dev.cams > 1), facing: 'user' };
    const c = cur;
    ui(); setPhase('dialing'); controls(false); setStatus(t('Включаем микрофон…'));
    armSafety(75_000);
    // Сначала устройства (по нажатию пользователя), и только потом звоним собеседнику: если доступа нет, ему не придёт «пустой» вызов
    let stream;
    try { stream = await media(video); } catch (e) {
      if (cur !== c) return;
      mediaFailed(e, () => start(convId, video));
      return;
    }
    if (cur !== c) { stream.getTracks().forEach((x) => x.stop()); return; }
    c.local = stream;
    setStatus(t('Соединение…'));
    c.invited = true;
    wsSend({ t: 'call-invite', convId, cid: c.cid, video: !!c.video });
    c.ackTimer = setTimeout(() => { if (cur === c && c.phase === 'dialing') { wsSend({ t: 'call-cancel', cid: c.cid, code: 'SIGNALING_ERROR' }); finish(describe('SIGNALING_ERROR').text, { sound: 'error', error: true }); } }, 10_000);
    maybeOffer();
  }

  async function maybeOffer() {
    const c = cur;
    if (!c || c.role !== 'caller' || !c.acked || !c.local || c.pc) return;
    try {
      const pc = makePc(); attachLocal();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await send('offer', { sdp: offer.sdp, video: c.video });
    } catch (e) {
      if (cur !== c) return;
      wsSend({ t: 'call-cancel', cid: c.cid, code: 'SIGNALING_ERROR' });
      finish(e.code === 'key_changed_unverified' ? e.message : e.message || t('Не удалось начать звонок'), { sound: 'error', error: true });
    }
  }

  // ---------- входящий ----------
  async function accept() {
    const c = cur;
    if (!c || c.phase !== 'incoming' || c.accepting) return;
    c.accepting = true;
    sfx.stopAll(); wantAccept = null;
    setPhase('connecting'); c.ui.info.style.opacity = '1'; setStatus(t('Включаем микрофон…')); controls(false);
    document.title = baseTitle;
    armSafety(60_000);
    try {
      // 1) проверка и доступ к устройствам — по нажатию «Принять»; 2) только потом сообщаем серверу, что звонок принят
      const pf = await preflight(c.video);
      if (!pf.ok) throw new CallError(pf.code, pf.device);
      const env = detectEnv(); const dev = await listDevices();
      c.canFlip = !!c.video && (env.mobile || dev.cams > 1); c.facing = 'user';
      c.local = await media(c.video);
      if (cur !== c) { c.local.getTracks().forEach((x) => x.stop()); return; }
      wsSend({ t: 'call-accept', cid: c.cid });
      setStatus(t('Соединение…'));
      // оффер мог ещё не дойти: ждём до 15 секунд (сервер при необходимости попросит собеседника прислать его заново)
      for (let i = 0; i < 150 && cur === c && !c.offerSdp; i++) await new Promise((r) => setTimeout(r, 100));
      if (cur !== c) return;
      if (!c.offerSdp) throw new CallError('SIGNALING_ERROR');
      const pc = makePc(); attachLocal();
      await pc.setRemoteDescription({ type: 'offer', sdp: c.offerSdp });
      await flushIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await send('answer', { sdp: answer.sdp }, false);
    } catch (e) {
      if (cur !== c) return;
      const code = e instanceof CallError ? e.code : 'MEDIA_ERROR';
      if (!c.local) wsSend({ t: 'call-reject', cid: c.cid, code }); // ещё не принимали: звонящий узнает, что не получилось
      else wsSend({ t: 'call-failed', cid: c.cid, reason: 'accept_failed', code });
      mediaFailed(e, null);
    }
  }

  function notifyIncoming(c, peer) {
    document.title = `📞 ${peer.displayName}`;
    if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    const opts = { body: peer.displayName, tag: 'gv-call', renotify: true, requireInteraction: true, icon: '/icon.svg', data: { url: `/#/c/${c.convId}` } };
    navigator.serviceWorker?.getRegistration().then((reg) => (reg ? reg.showNotification(t('Входящий звонок'), opts) : new Notification(t('Входящий звонок'), opts))).catch(() => {});
  }

  // ---------- события сервера ----------
  /** Нам звонят. */
  async function onRing(ev) {
    if (cur) {
      if (cur.cid === ev.cid) return;
      // одновременный вызов: мы сами звоним этому человеку и ждём ответа сервера — запомним, сервер подтвердит «встречный»
      if (cur.role === 'caller' && cur.peerId === ev.from && cur.phase === 'dialing') {
        cur.glareRing = ev; wantAccept = ev.cid;
        // своё приглашение ещё не отправлено (идёт доступ к микрофону) — сразу принимаем встречный, без «занято»
        if (!cur.invited) { const r = cur.glareRing; silentDrop(); return onRing(r); }
        return;
      }
      wsSend({ t: 'call-reject', cid: ev.cid }); // сюда попадать не должны (сервер не соединяет занятых), но на всякий случай
      return;
    }
    if (!S.convs.has(ev.convId)) await C.refreshConv(ev.convId).catch(() => {});
    if (!S.convs.get(ev.convId)) { wsSend({ t: 'call-reject', cid: ev.cid }); return; }
    const peer = C.peerOf(S.convs.get(ev.convId)) || { displayName: '?' };
    cur = { cid: ev.cid, convId: ev.convId, peerId: ev.from, video: ev.kind === 'video', pendingIce: [], sent: [], role: 'callee', phase: 'incoming' };
    const early = earlySig.get(ev.cid); if (early) { cur.offerSdp = String(early.sdp); earlySig.delete(ev.cid); }
    ui(); setPhase('incoming'); controls(true);
    setStatus(cur.video ? t('Входящий видеозвонок') : t('Входящий звонок'));
    armSafety(70_000);
    if (wantAccept === ev.cid) return accept();
    if (S.me.presenceMode !== 'dnd') sfx.loop('ringtone');
    notifyIncoming(cur, peer);
  }

  /** Сервер принял приглашение: можно отправлять оффер. */
  function onAck(ev) {
    if (!cur || cur.cid !== ev.cid) return;
    clearTimeout(cur.ackTimer);
    cur.acked = true; setPhase('ringing-out'); controls(false); setStatus(t('Вызов…'));
    sfx.loop('ringback');
    maybeOffer();
  }

  /** Сервер отказал в звонке (или подсказал, что уже есть встречный). */
  function onFail(ev) {
    if (ev.entry) addCall(ev.entry);
    if (!cur || (ev.cid && ev.cid !== cur.cid)) { if (ev.reason === 'self_busy') toast(t('Вы уже в звонке')); return; }
    const c = cur;
    if (ev.reason === 'glare') {
      // встречный звонок: наш вызов не создан, принимаем тот, что идёт нам
      const ring = c.glareRing; const other = ev.other;
      silentDrop(); wantAccept = other;
      if (ring && ring.cid === other) onRing(ring); else onRing({ cid: other, convId: c.convId, from: c.peerId, kind: c.video ? 'video' : 'voice' }).catch(() => {});
      return;
    }
    const map = {
      in_call: [t('Пользователь разговаривает'), 'busy'], busy_other: [t('Абонент занят другим вызовом'), 'busy'], offline: [t('Собеседник не в сети'), 'error'],
      rate: [t('Слишком много звонков подряд. Подождите минуту.'), 'error'], self_busy: [t('Вы уже в звонке'), 'error'], forbidden: [t('Звонок невозможен'), 'error'],
    };
    const [msg, sound] = map[ev.reason] || [t('Звонок невозможен'), 'error'];
    finish(msg, { sound, error: sound === 'error' });
  }
  /** Убрать свой несостоявшийся вызов без звуков и сообщений. */
  function silentDrop() { finish(null, { sound: null }); }

  function onState(ev) {
    if (!cur || cur.cid !== ev.cid) return;
    if (ev.state === 'accepted') {
      if (cur.role === 'callee' && cur.phase === 'incoming' && !cur.accepting) { finish(t('Звонок принят на другом устройстве'), { sound: null }); return; }
      if (cur.role === 'caller') { sfx.stopAll(); setPhase('connecting'); setStatus(t('Соединение…')); controls(false); clearTimeout(cur.safety); armSafety(60_000); }
    }
  }

  /** Звонок завершён на сервере: итоговый статус пришёл обеим сторонам. */
  function onEnded(ev) {
    if (ev.entry) addCall(ev.entry);
    const me = S.me.id;
    if (cur && cur.cid === ev.cid) {
      const callee = cur.role === 'callee';
      const lost = ev.reason === 'connection_lost' || ev.reason === 'logout';
      const map = {
        completed: [t('Звонок завершён'), 'end'],
        missed: [callee ? t('Вы не ответили') : describe('CALL_TIMEOUT').text, 'end'],
        declined: [describe('CALL_REJECTED').text, 'busy'],
        cancelled: [callee ? t('Звонок отменён') : null, 'end'],
        busy: [t('Абонент занят'), 'busy'],
        failed: [ev.reason === 'callee_media_error' ? t('У собеседника не получилось включить микрофон. Попросите его проверить доступ к микрофону') : describe('ICE_CONNECTION_FAILED').text, 'error'],
      };
      let [msg, sound] = map[ev.status] || [t('Звонок завершён'), 'end'];
      if (lost) { msg = t('Соединение потеряно'); sound = 'error'; }
      finish(msg, { sound, error: sound === 'error' });
      return;
    }
    // Звонок, который мы не видели на экране (например, нас не было в сети или мы были заняты): показываем «пропущенный»
    const e = ev.entry;
    if (e && e.calleeId === me && ['missed', 'cancelled', 'busy'].includes(e.status)) {
      const name = C.userName(e.callerId);
      toast(t('Пропущенный звонок от {name}', { name }), { ms: 6000 });
      sfx.play('pop');
    }
    if (wantAccept === ev.cid) wantAccept = null;
  }

  /** После (пере)подключения WebSocket сервер сообщает, какой звонок у нас на самом деле идёт. */
  function onSync(ev) {
    const srv = ev.call;
    if (!srv) { if (cur && cur.phase !== 'dialing') finish(t('Звонок завершён'), { sound: 'end' }); return; }
    if (cur && cur.cid === srv.cid) return; // та же сессия — продолжаем
    if (cur) return; // мы в другом звонке: сервер разберётся по таймерам
    if (srv.role === 'callee' && srv.state === 'ringing') onRing({ cid: srv.cid, convId: srv.convId, from: srv.peerId, kind: srv.kind });
    else wsSend({ t: 'call-end', cid: srv.cid }); // после перезагрузки страницы медиа-сессию не восстановить — закрываем, чтобы не оставалось «зависших» звонков
  }

  /** Собеседник вернулся в сеть и просит повторить оффер/ICE. */
  async function onNeedOffer(ev) {
    if (!cur || cur.cid !== ev.cid || cur.role !== 'caller') return;
    for (const s of [...cur.sent]) await trySend(s.op, s.data, false);
  }
  function onSigFail(ev) {
    if (!cur || (ev.cid && ev.cid !== cur.cid)) return;
    if (ev.reason === 'forbidden') { wsSend({ t: 'call-end', cid: cur.cid }); finish(t('Звонок невозможен'), { sound: 'error', error: true }); }
    // offline / no_call: за состояние отвечает сервер (grace-период и call-ended)
  }

  /** Сигнал WebRTC (SDP/ICE) от собеседника. */
  const seenSig = new Set();
  async function onSig(ev) {
    // одно и то же сообщение может прийти дважды (два сокета/переподключение) — обрабатываем один раз
    const sk = `${ev.convId}:${ev.mid}`;
    if (ev.mid != null) { if (seenSig.has(sk)) return; seenSig.add(sk); if (seenSig.size > 400) seenSig.delete(seenSig.values().next().value); }
    const p = await S.messenger.openSignal(ev.convId, ev.from, ev.mid, ev.env);
    if (!p || typeof p.cid !== 'string') return;
    if (p.op === 'offer') {
      if (!cur || cur.cid !== p.cid) { earlySig.set(p.cid, p); setTimeout(() => earlySig.delete(p.cid), 15_000); return; }
      if (cur.role === 'callee' && cur.pc?.remoteDescription && p.restart) {
        // повторное подключение (ICE-рестарт) после потери сети: отвечаем на новый оффер
        try {
          await cur.pc.setRemoteDescription({ type: 'offer', sdp: String(p.sdp) });
          const ans = await cur.pc.createAnswer(); await cur.pc.setLocalDescription(ans);
          await send('answer', { sdp: ans.sdp }, false);
        } catch { /* сработает таймер connFailed */ }
        return;
      }
      if (cur.role === 'callee' && !cur.offerSdp) cur.offerSdp = String(p.sdp);
      return;
    }
    if (!cur || cur.cid !== p.cid || cur.peerId !== ev.from) return;
    try {
      if (p.op === 'answer' && cur.role === 'caller' && cur.pc && (!cur.pc.remoteDescription || cur.pc.signalingState === 'have-local-offer')) { await cur.pc.setRemoteDescription({ type: 'answer', sdp: String(p.sdp) }); await flushIce(); }
      else if (p.op === 'ice' && p.candidate) { if (cur.pc?.remoteDescription) await cur.pc.addIceCandidate(p.candidate).catch(() => {}); else cur.pendingIce.push(p.candidate); }
    } catch { connFailed(); }
  }

  async function shareScreen() {
    try {
      const st = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const track = st.getVideoTracks()[0];
      const sender = cur.pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(track);
      track.onended = async () => { const cam = cur?.local?.getVideoTracks()[0]; if (cam && sender) await sender.replaceTrack(cam); };
    } catch { /* пользователь отменил */ }
  }

  // закрытие вкладки или выход: сообщаем серверу сразу, не дожидаясь тайм-аута
  window.addEventListener('pagehide', () => { if (cur) { try { hangup(); } catch { /* */ } } });

  return { start, hangup, onSig, onRing, onAck, onFail, onState, onEnded, onSync, onNeedOffer, onSigFail, active: () => !!cur, wantsSound: () => prefs.get('sfx', '1') === '1' };
}
