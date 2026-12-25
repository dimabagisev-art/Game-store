// Фоновые уведомления (Web Push). Работают, когда вкладка закрыта или вы не в сети.
// Текст сообщения расшифровывается на устройстве service worker'ом (sw-crypto.js); сервер и push-сервис видят только шифртекст.
import * as A from './api.js';
import { S, prefs } from './state.js';

// «Хочу уведомления» запоминается отдельно для каждого аккаунта на этом устройстве
const wantKey = () => `pushWanted.${S.me?.id ?? 0}`;
const detailKey = () => `pushDetail.${S.me?.id ?? 0}`;
import { unb64u } from './crypto.js';

export const DETAILS = ['full', 'name', 'none'];

export function pushSupport() {
  const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && location.protocol !== 'file:';
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  // На iPhone/iPad Web Push работает только у сайта, добавленного на экран «Домой» (iOS 16.4+)
  return { ok, needsInstall: ios && !standalone, ios };
}

async function registration() {
  return (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register('/sw.js'));
}
async function currentSub() {
  const reg = await navigator.serviceWorker.ready;
  return { reg, sub: await reg.pushManager.getSubscription() };
}

/** Состояние для настроек: поддерживается ли, разрешено ли, включено ли на этом устройстве. */
export async function pushState() {
  const sup = pushSupport();
  if (!sup.ok) return { ...sup, permission: 'unsupported', subscribed: false, detail: 'full' };
  const permission = Notification.permission;
  let subscribed = false, detail = prefs.get(detailKey(), 'full');
  try {
    const { sub } = await currentSub();
    if (sub) {
      const r = await A.get(`/push/status?endpoint=${encodeURIComponent(sub.endpoint)}`);
      subscribed = !!r.subscribed; if (r.detail) detail = r.detail;
    }
  } catch { /* нет сети — считаем выключенным */ }
  return { ...sup, permission, subscribed, detail };
}

/** Включить уведомления: вызывать только из обработчика нажатия кнопки (браузер спрашивает разрешение). */
export async function enablePush(detail = 'full') {
  const sup = pushSupport();
  if (!sup.ok) return { ok: false, code: 'unsupported' };
  if (sup.needsInstall) return { ok: false, code: 'install' };
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return { ok: false, code: perm === 'denied' ? 'denied' : 'dismissed' };
  try {
    await registration();
    const { reg, sub: old } = await currentSub();
    const { publicKey } = await A.get('/push/key');
    const sub = old || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(publicKey) }));
    await A.post('/push/subscribe', { subscription: sub.toJSON(), detail });
    prefs.set(wantKey(), '1'); prefs.set(detailKey(), detail);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: 'error', message: e?.message };
  }
}

export async function setPushDetail(detail) {
  const { sub } = await currentSub();
  if (!sub) return false;
  await A.post('/push/subscribe', { subscription: sub.toJSON(), detail });
  prefs.set(detailKey(), detail);
  return true;
}

export async function disablePush({ forget = true } = {}) {
  try {
    const { sub } = await currentSub();
    if (sub) { try { await A.post('/push/unsubscribe', { endpoint: sub.endpoint }); } catch { /* сессия уже закрыта */ } await sub.unsubscribe(); }
  } catch { /* ignore */ }
  if (forget) prefs.set(wantKey(), '0');
}

/** После входа и при запуске: если пользователь включал уведомления, привязываем подписку к текущему сеансу (без запросов разрешений). */
export async function resyncPush() {
  try {
    if (!pushSupport().ok || Notification.permission !== 'granted' || prefs.get(wantKey(), '0') !== '1') return;
    const { sub } = await currentSub();
    if (sub) await A.post('/push/subscribe', { subscription: sub.toJSON(), detail: prefs.get(detailKey(), 'full') });
    else await enablePush(prefs.get(detailKey(), 'full'));
  } catch { /* повторим при следующем запуске */ }
}
