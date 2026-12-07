// Аудио- и видеозвонки 1-на-1 на WebRTC. Сигнализация (SDP/ICE) идёт через WebSocket в E2EE-конвертах:
// сервер видит только факт пересылки. Медиа шифруется самим WebRTC (DTLS-SRTP), а отпечатки DTLS лежат в зашифрованном SDP,
// поэтому сервер не может подменить медиа-ключи. Без TURN-сервера звонок за строгим NAT может не соединиться (см. документацию).
import { h, clear, icon, avatar, toast } from './ui.js';
import { t } from './i18n.js';
import { S } from './state.js';
import * as C from './core.js';

export function createCalls() {
  let cur = null;

  const send = async (op, data = {}) => {
    if (!cur) return;
    // фиксируем параметры звонка заранее: пока шифруется сигнал, cur может обнулиться (например, при завершении)
    const { convId, peerId, cid } = cur;
    const conv = S.convs.get(convId);
    const { mid, env } = await S.messenger.sealSignal(conv, peerId, { op, cid, ...data });
    if (S.ws?.readyState === 1) S.ws.send(JSON.stringify({ t: 'sig', convId, to: peerId, mid, env, cid }));
  };
  const trySend = (op, data) => send(op, data).catch(() => {});

  function ui() {
    const peer = C.peerOf(S.convs.get(cur.convId)) || { displayName: '?' };
    const remote = h('video', { class: 'remote', autoplay: true, playsinline: true });
    const local = h('video', { class: 'local', autoplay: true, playsinline: true, muted: true, hidden: true });
    const status = h('div', { class: 'hint', style: 'color:#cbd5e1' });
    const info = h('div', { class: 'cinfo' }, h('div', null, h('div', { style: 'display:flex;justify-content:center;margin-bottom:12px' }, avatar(peer, { size: 'lg' })), h('div', { class: 'name', text: peer.displayName }), status));
    const ctl = h('div', { class: 'ctl' });
    const el = h('div', { class: 'call', role: 'dialog', 'aria-label': t('Звонок') }, remote, local, info, ctl);
    document.body.append(el);
    cur.ui = { el, remote, local, status, ctl, info };
    return cur.ui;
  }
  const setStatus = (s) => { if (cur?.ui) cur.ui.status.textContent = s; };
  const btn = (name, label, cls, fn) => h('button', { type: 'button', class: cls, title: label, 'aria-label': label, onclick: fn }, icon(name, ''));

  function controls(incoming) {
    const { ctl } = cur.ui;
    clear(ctl);
    if (incoming) {
      ctl.append(btn('hangup', t('Отклонить'), 'end', () => { trySend('reject'); finish(); }), btn(cur.video ? 'video' : 'phone', t('Принять'), 'acc', accept));
      return;
    }
    const mic = btn('mic', t('Микрофон'), '', () => { const on = !cur.local.getAudioTracks().every((x) => x.enabled); cur.local.getAudioTracks().forEach((x) => (x.enabled = on)); mic.classList.toggle('off', !on); });
    ctl.append(mic);
    if (cur.video) {
      const cam = btn('video', t('Камера'), '', () => { const on = !cur.local.getVideoTracks().every((x) => x.enabled); cur.local.getVideoTracks().forEach((x) => (x.enabled = on)); cam.classList.toggle('off', !on); });
      ctl.append(cam);
    }
    if (navigator.mediaDevices?.getDisplayMedia && cur.video) ctl.append(btn('screen', t('Показать экран'), '', shareScreen));
    ctl.append(btn('hangup', t('Завершить'), 'end', () => { trySend('end'); finish(); }));
  }

  async function media(video) {
    try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false }); }
    catch (e) {
      if (video) { try { const a = await navigator.mediaDevices.getUserMedia({ audio: true }); cur.video = false; toast(t('Камера недоступна — звонок будет аудио')); return a; } catch { /* дальше */ } }
      throw new Error(t('Нет доступа к микрофону или камере. Разрешите доступ в браузере.'));
    }
  }
  function makePc() {
    const pc = new RTCPeerConnection({ iceServers: S.config.iceServers || [] });
    cur.pc = pc;
    pc.onicecandidate = (e) => { if (e.candidate) trySend('ice', { candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      cur.remote ||= new MediaStream();
      cur.remote.addTrack(e.track);
      cur.ui.remote.srcObject = cur.remote;
      cur.ui.remote.play?.().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (!cur || cur.pc !== pc) return;
      if (pc.connectionState === 'connected') { cur.t0 = Date.now(); clearTimeout(cur.ring); tick(); cur.ui.info.style.opacity = cur.video ? '0' : '1'; }
      if (pc.connectionState === 'failed') { toast(S.config.hasTurn ? t('Не удалось установить соединение') : t('Не удалось соединиться: возможно, нужен TURN-сервер (у вас или у собеседника строгий NAT)'), { error: true, ms: 6000 }); trySend('end'); finish(); }
    };
    return pc;
  }
  function tick() {
    if (!cur?.t0) return;
    const s = Math.floor((Date.now() - cur.t0) / 1000);
    setStatus(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    cur.timer = setTimeout(tick, 1000);
  }
  function attachLocal() {
    cur.ui.local.srcObject = cur.local;
    cur.ui.local.hidden = !cur.local.getVideoTracks().length;
    for (const tr of cur.local.getTracks()) cur.pc.addTrack(tr, cur.local);
  }
  function finish(msg) {
    if (!cur) return;
    const c = cur; cur = null;
    clearTimeout(c.ring); clearTimeout(c.timer);
    c.local?.getTracks().forEach((x) => x.stop());
    try { c.pc?.close(); } catch { /* */ }
    c.ui?.el.remove();
    if (msg) toast(msg);
  }
  async function flushIce() {
    for (const cand of cur.pendingIce.splice(0)) await cur.pc.addIceCandidate(cand).catch(() => {});
  }

  async function start(convId, video) {
    if (cur) { toast(t('Вы уже в звонке')); return; }
    const conv = S.convs.get(convId);
    const peer = C.peerOf(conv);
    if (!peer || peer.deleted || peer.isBlocked) return;
    if (!window.RTCPeerConnection) { toast(t('Этот браузер не поддерживает звонки'), { error: true }); return; }
    cur = { cid: S.messenger.newMid(), convId, peerId: peer.id, video, pendingIce: [], role: 'caller' };
    ui(); controls(false); setStatus(t('Соединение…'));
    try {
      cur.local = await media(video);
      const pc = makePc();
      attachLocal();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await send('offer', { sdp: offer.sdp, video: cur.video });
      setStatus(t('Вызов…'));
      cur.ring = setTimeout(() => { trySend('end'); finish(t('Нет ответа')); }, 45_000);
    } catch (e) {
      const key = e.code === 'key_changed_unverified';
      finish(); toast(key ? e.message : e.message || t('Не удалось начать звонок'), { error: true });
    }
  }

  async function accept() {
    try {
      cur.ui.info.style.opacity = '1';
      setStatus(t('Соединение…')); controls(false);
      cur.local = await media(cur.video);
      const pc = makePc();
      attachLocal();
      await pc.setRemoteDescription({ type: 'offer', sdp: cur.offerSdp });
      await flushIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await send('answer', { sdp: answer.sdp });
    } catch (e) { trySend('end'); finish(); toast(e.message, { error: true }); }
  }

  /** Событие {t:'sig'} от сервера. */
  async function onSig(ev) {
    const p = await S.messenger.openSignal(ev.convId, ev.from, ev.mid, ev.env);
    if (!p || typeof p.cid !== 'string') return;
    if (p.op === 'offer') {
      const conv = S.convs.get(ev.convId);
      if (!conv || conv.kind !== 'dm') return;
      if (cur) { // уже заняты (кроме повторного оффера от того же звонка)
        if (cur.cid !== p.cid) { const save = cur; cur = { cid: p.cid, convId: ev.convId, peerId: ev.from }; await trySend('busy'); cur = save; }
        return;
      }
      cur = { cid: p.cid, convId: ev.convId, peerId: ev.from, video: !!p.video, offerSdp: String(p.sdp), pendingIce: [], role: 'callee' };
      ui(); controls(true); setStatus(p.video ? t('Входящий видеозвонок') : t('Входящий звонок'));
      cur.ring = setTimeout(() => { trySend('reject'); finish(); }, 45_000);
      return;
    }
    if (!cur || cur.cid !== p.cid || cur.peerId !== ev.from) return;
    try {
      if (p.op === 'answer' && cur.role === 'caller') { clearTimeout(cur.ring); await cur.pc.setRemoteDescription({ type: 'answer', sdp: String(p.sdp) }); await flushIce(); setStatus(t('Соединение…')); }
      else if (p.op === 'ice' && p.candidate) { if (cur.pc?.remoteDescription) await cur.pc.addIceCandidate(p.candidate).catch(() => {}); else cur.pendingIce.push(p.candidate); }
      else if (p.op === 'end') finish(t('Звонок завершён'));
      else if (p.op === 'reject') finish(t('Звонок отклонён'));
      else if (p.op === 'busy') finish(t('Абонент занят'));
    } catch { finish(); }
  }
  function onFail(ev) {
    if (!cur || (ev.cid && ev.cid !== cur.cid)) return;
    finish(ev.reason === 'offline' ? t('Собеседник не в сети') : t('Звонок невозможен'));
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

  return { start, onSig, onFail, active: () => !!cur };
}
