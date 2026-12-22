// Уведомления в браузере и звук. Текст сообщения расшифровывается у вас на устройстве; по умолчанию в уведомлении его нет.
import { S, prefs, on } from './state.js';
import { t } from './i18n.js';
import * as C from './core.js';
import * as api from './api.js';
import { unb64u } from './crypto.js';
import { setPushSettings } from './push-store.js';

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

// ---------- Фоновые push-уведомления (когда вкладка закрыта или вы не в сети) ----------
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** Что service worker покажет без открытого сайта: нужна ли расшифровка текста и тексты на вашем языке. */
export async function savePushSettings() {
  await setPushSettings({ showText: prefs.get('notifyText', '0') === '1', userId: S.me?.id || null, strings: { newMessage: t('Новое сообщение'), file: t('Файл') } });
}
async function currentSub(reg) { try { return await reg.pushManager.getSubscription(); } catch { return null; } }
export async function pushActive() {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker.ready;
  return !!(await currentSub(reg)) && prefs.get('pushOn', '0') === '1';
}
/** Включить: запрос разрешения (только по нажатию), подписка в браузере и на сервере. Возвращает 'granted' | 'denied' | 'default' | 'unsupported' | 'error'. */
export async function enablePush() {
  if (!pushSupported()) return 'unsupported';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm;
  try {
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api.get('/push/key');
    let sub = await currentSub(reg);
    if (!sub) sub = await subscribeFresh(reg, publicKey);
    try { await api.post('/push/subscribe', sub.toJSON()); } catch (e) {
      if (e.status !== 400) throw e;
      await sub.unsubscribe().catch(() => {}); // подписка от старого ключа сервера — делаем заново
      sub = await subscribeFresh(reg, publicKey);
      await api.post('/push/subscribe', sub.toJSON());
    }
    prefs.set('pushOn', '1');
    await savePushSettings();
    return 'granted';
  } catch { return 'error'; }
}
async function subscribeFresh(reg, publicKey) {
  try { return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(publicKey) }); } catch {
    const old = await currentSub(reg); await old?.unsubscribe().catch(() => {});
    return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(publicKey) });
  }
}
export async function disablePush() {
  prefs.set('pushOn', '0');
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await currentSub(reg);
    if (sub) { await api.post('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  } catch { /* ignore */ }
}
/** После входа в аккаунт: если пуши были включены на этом устройстве — заново привязываем подписку к новой сессии. */
export async function syncPush() {
  try {
    if (!pushSupported() || prefs.get('pushOn', '0') !== '1' || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await currentSub(reg);
    if (!sub) return;
    await api.post('/push/subscribe', sub.toJSON());
    await savePushSettings();
  } catch { /* повторится при следующем входе */ }
}
