// Звуки интерфейса и звонков. Всё синтезируется на лету через WebAudio — никаких аудиофайлов и внешних загрузок.
// Звуки можно выключить в настройках («Звуки звонков и интерфейса»).
import { prefs } from './state.js';

let ctx = null;
const enabled = () => prefs.get('sfx', '1') === '1';
const volume = () => Math.max(0, Math.min(1, Number(prefs.get('sfxVol', '0.7')) || 0));

function audio() {
  try {
    ctx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  } catch { return null; }
}
// Браузеры разрешают звук только после действия пользователя — «разбудим» контекст при первом касании.
for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, () => audio(), { once: true, passive: true });

/** Один тон: частота, начало (сек от сейчас), длительность, громкость, форма волны. */
function tone(c, dest, { f, at = 0, dur = 0.2, gain = 0.25, type = 'sine', slideTo = null }) {
  const o = c.createOscillator(), g = c.createGain();
  const t0 = c.currentTime + at;
  o.type = type; o.frequency.setValueAtTime(f, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(dest);
  o.start(t0); o.stop(t0 + dur + 0.05);
}

// «Партитуры» звуков: список тонов и общая длина цикла (для зацикленных).
const SOUNDS = {
  chessMove: { tones:[{f:415,slideTo:146,dur:.085,type:'triangle'},{f:900,dur:.06,gain:.08}] },
  chessTake: { tones:[{f:295,slideTo:99,dur:.12,type:'triangle'},{f:510,at:.065,dur:.08}] },
  chessCheck: { tones:[{f:554,dur:.14},{f:830,at:.09,dur:.18}] },
  chessCastle: { tones:[{f:330,slideTo:180,dur:.1},{f:415,slideTo:220,at:.12,dur:.095}] },
  chessWin: { tones:[392,494,587,784].map((f,i)=>({f,at:i*.105,dur:.3,gain:.16})) },
  chessLoss: { tones:[349,294,220].map((f,i)=>({f,at:i*.14,dur:.32,gain:.12})) },
  // входящий: бодрая двухтактовая мелодия
  ringtone: { len: 2.4, tones: [
    { f: 659, at: 0, dur: 0.16 }, { f: 880, at: 0.18, dur: 0.16 }, { f: 1175, at: 0.36, dur: 0.28 },
    { f: 659, at: 0.8, dur: 0.16 }, { f: 880, at: 0.98, dur: 0.16 }, { f: 1175, at: 1.16, dur: 0.28 } ] },
  // исходящий «гудок»: два тона 425/480 Гц, 1 с звучит, 3 с пауза — привычный сигнал вызова
  ringback: { len: 4, tones: [{ f: 425, at: 0, dur: 1, gain: 0.12 }, { f: 480, at: 0, dur: 1, gain: 0.12 }] },
  // звонок соединился: две восходящие ноты
  connect: { len: 0, tones: [{ f: 660, at: 0, dur: 0.14 }, { f: 990, at: 0.13, dur: 0.24 }] },
  // звонок завершён: две нисходящие ноты
  end: { len: 0, tones: [{ f: 700, at: 0, dur: 0.14 }, { f: 440, at: 0.13, dur: 0.3 }] },
  // занято: короткие гудки
  busy: { len: 0, tones: [0, 0.5, 1].flatMap((at) => [{ f: 480, at, dur: 0.3, gain: 0.15 }, { f: 620, at, dur: 0.3, gain: 0.15 }]) },
  // отклонён/ошибка
  error: { len: 0, tones: [{ f: 300, at: 0, dur: 0.25, type: 'triangle' }, { f: 220, at: 0.2, dur: 0.3, type: 'triangle' }] },
  // новое сообщение / уведомление
  pop: { len: 0, tones: [{ f: 880, at: 0, dur: 0.1, gain: 0.15 }] },
  // подарок получен: «блеск»
  gift: { len: 0, tones: [{ f: 784, at: 0, dur: 0.15 }, { f: 988, at: 0.1, dur: 0.15 }, { f: 1319, at: 0.2, dur: 0.15 }, { f: 1568, at: 0.3, dur: 0.4 }] },
  // монеты
  coin: { len: 0, tones: [{ f: 1318, at: 0, dur: 0.08, type: 'square', gain: 0.1 }, { f: 1760, at: 0.08, dur: 0.3, type: 'square', gain: 0.1 }] },
  // успешное действие
  ok: { len: 0, tones: [{ f: 523, at: 0, dur: 0.1, gain: 0.15 }, { f: 784, at: 0.08, dur: 0.18, gain: 0.15 }] },
  // сделка с NFT: «кассовый» аккорд с мерцанием
  nftdeal: { len: 0, tones: [{ f: 523, at: 0, dur: 0.12, gain: 0.14 }, { f: 659, at: 0.07, dur: 0.12, gain: 0.14 }, { f: 784, at: 0.14, dur: 0.14, gain: 0.14 }, { f: 1047, at: 0.22, dur: 0.4, gain: 0.14 }, { f: 2093, at: 0.3, dur: 0.25, gain: 0.05, type: 'triangle' }] },
  // верификация: торжественная восходящая фанфара
  verify: { len: 0, tones: [{ f: 392, at: 0, dur: 0.14, gain: 0.15 }, { f: 523, at: 0.12, dur: 0.14, gain: 0.15 }, { f: 659, at: 0.24, dur: 0.14, gain: 0.15 }, { f: 784, at: 0.36, dur: 0.5, gain: 0.16 }, { f: 1568, at: 0.4, dur: 0.4, gain: 0.05, type: 'triangle' }] },
  // кошелёк заблокирован / разблокирован
  lock: { len: 0, tones: [{ f: 660, at: 0, dur: 0.08, gain: 0.12 }, { f: 330, at: 0.07, dur: 0.18, gain: 0.12 }] },
};

function playOnce(name) {
  const def = SOUNDS[name]; if (!def || !enabled()) return;
  const c = audio(); if (!c) return;
  const master = c.createGain(); master.gain.value = volume(); master.connect(c.destination);
  for (const x of def.tones) tone(c, master, x);
}

const loops = new Map();
/** Зациклить звук (рингтон, гудок). Возвращает функцию остановки. Повторный вызов с тем же именем ничего не дублирует. */
function loop(name) {
  if (loops.has(name)) return loops.get(name);
  const def = SOUNDS[name];
  let stopped = false, timer = null;
  const stop = () => { stopped = true; clearTimeout(timer); loops.delete(name); if (name === 'ringtone') try { navigator.vibrate?.(0); } catch { /* */ } };
  loops.set(name, stop);
  const cycle = () => {
    if (stopped) return;
    playOnce(name);
    if (name === 'ringtone') try { navigator.vibrate?.([400, 200, 400]); } catch { /* */ }
    timer = setTimeout(cycle, def.len * 1000);
  };
  cycle();
  return stop;
}
function stopAll() { for (const s of [...loops.values()]) s(); }

export const sfx = { play: playOnce, loop, stopAll, enabled, unlock: audio };
