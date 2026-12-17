// Уведомления в браузере и звук. Текст сообщения расшифровывается у вас на устройстве; по умолчанию в уведомлении его нет.
import { S, prefs, on } from './state.js';
import { t } from './i18n.js';
import * as C from './core.js';

export async function enableNotifications() {
  if (!('Notification' in window)) return 'unsupported';
  return Notification.requestPermission();
}
let audioCtx;
function beep() {
  if (prefs.get('sound', '1') !== '1') return;
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = 880; g.gain.value = 0.05; o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.12);
  } catch { /* автоплей запрещён */ }
}
export function initNotifications(openChat) {
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.t === 'open') openChat(e.data.url); });
  return on('incoming', async (ev) => {
    const { conv, entry } = ev.detail;
    if (conv.me.muted || S.me.presenceMode === 'dnd') return;
    const focused = !document.hidden && S.activeId === conv.id;
    if (focused) return;
    beep();
    if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
    const body = prefs.get('notifyText', '0') === '1' && entry.ok ? C.previewOf(entry.payload).slice(0, 120) : t('Новое сообщение');
    const title = prefs.get('notifyText', '0') === '1' ? C.convTitle(conv) : 'GameVault Messenger';
    const opts = { body, tag: `c${conv.id}`, icon: '/icon.svg', data: { url: `/#/c/${conv.id}` } };
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) reg.showNotification(title, opts); else new Notification(title, opts);
    } catch { /* ignore */ }
  });
}
