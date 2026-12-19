// GAMEVAULT CALLS 2.0 — разрешения, диагностика и обучение.
//
// Правила:
//  • Доступ к микрофону/камере запрашивается ТОЛЬКО по действию пользователя (нажатие «Позвонить», «Принять», «Проверить ещё раз»);
//    проверки до запроса (preflight) ничего не включают — они лишь читают состояние разрешений и список устройств.
//  • Сайт не может сам изменить запрещённое разрешение: это делает только пользователь в настройках браузера или устройства.
//    Поэтому при запрете мы показываем понятную инструкцию, а не обещаем «исправить» разрешение.
//  • Технические коды (MIC_PERMISSION_DENIED и т.п.) отправляются серверу для статистики и никогда не показываются пользователю —
//    ему показывается человеческое сообщение.
import { h, clear, icon, modal, toast } from './ui.js';
import { t } from './i18n.js';
import { prefs } from './state.js';

/** Коды диагностики. Совпадают с DIAG_CODES на сервере (server/calls.js). */
export const CODES = [
  'MIC_PERMISSION_DENIED', 'CAMERA_PERMISSION_DENIED', 'DEVICE_NOT_FOUND', 'DEVICE_BUSY', 'NETWORK_ERROR', 'SIGNALING_ERROR',
  'ICE_CONNECTION_FAILED', 'CALL_TIMEOUT', 'CALL_REJECTED', 'UNSUPPORTED_BROWSER', 'MEDIA_ERROR', 'MIC_NOT_WORKING',
];

/** Человеческие сообщения. Ключ — код; {help} — показывать кнопку «Как разрешить доступ». */
export function describe(code, device = 'mic') {
  const dev = device === 'camera' ? t('камеры') : t('микрофона');
  const map = {
    MIC_PERMISSION_DENIED: { text: t('Не удалось начать звонок. GameVault Messenger не получил разрешение на использование микрофона'), help: true },
    CAMERA_PERMISSION_DENIED: { text: t('GameVault Messenger не получил разрешение на использование камеры. Звонок будет без видео'), help: true },
    MIC_NOT_WORKING: { text: t('Доступ к микрофону разрешён, но микрофон не работает. Проверьте, что он не отключён кнопкой или в настройках устройства и не занят другой программой'), help: false },
    DEVICE_NOT_FOUND: { text: device === 'camera' ? t('Камера не найдена. Подключите её и попробуйте ещё раз') : t('Микрофон не найден. Подключите микрофон или наушники с микрофоном и попробуйте ещё раз'), help: false },
    DEVICE_BUSY: { text: t('Устройство {dev} сейчас используется другим приложением. Закройте его и попробуйте ещё раз', { dev }), help: false },
    NETWORK_ERROR: { text: t('Проблема с интернет-соединением. Проверьте сеть и попробуйте ещё раз'), help: false },
    SIGNALING_ERROR: { text: t('Не удалось связаться с сервером звонков. Попробуйте ещё раз через несколько секунд'), help: false },
    ICE_CONNECTION_FAILED: { text: t('Не удалось установить соединение с собеседником. Возможно, у одного из вас ограничена сеть (корпоративная сеть, VPN, строгий NAT)'), help: false },
    CALL_TIMEOUT: { text: t('Пользователь не ответил'), help: false },
    CALL_REJECTED: { text: t('Пользователь отклонил вызов'), help: false },
    UNSUPPORTED_BROWSER: { text: t('Этот браузер или соединение не поддерживает звонки. Откройте сайт по https:// в актуальном Chrome, Safari, Firefox или Edge'), help: false },
    MEDIA_ERROR: { text: t('Не удалось включить микрофон или камеру. Попробуйте ещё раз'), help: false },
  };
  return map[code] || map.MEDIA_ERROR;
}

export class CallError extends Error {
  constructor(code, device = 'mic', cause = null) {
    super(describe(code, device).text);
    this.code = code; this.device = device; this.cause = cause;
  }
}

// ---------- среда ----------
/** Платформа и браузер — по User-Agent (приблизительно; используется только для подбора инструкции). */
export function detectEnv(ua = navigator.userAgent || '') {
  const os = /Android/i.test(ua) ? 'android' : /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) ? 'ios' : 'desktop';
  const browser = /SamsungBrowser/i.test(ua) ? 'Samsung Internet' : /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : t('ваш браузер');
  return { os, browser, mobile: os !== 'desktop' };
}

/** Есть ли всё, что нужно для звонков (без запроса доступа). Возвращает код проблемы или null. */
export function supportIssue() {
  if (!window.RTCPeerConnection) return 'UNSUPPORTED_BROWSER';
  if (!navigator.mediaDevices?.getUserMedia) return 'UNSUPPORTED_BROWSER'; // нет https или очень старый браузер
  if (window.isSecureContext === false) return 'UNSUPPORTED_BROWSER';
  return null;
}

/** Состояние разрешения: 'granted' | 'denied' | 'prompt' | 'unknown' (Safari/старые браузеры не умеют спрашивать). Ничего не включает. */
export async function permissionState(name) {
  try {
    if (!navigator.permissions?.query) return 'unknown';
    return (await navigator.permissions.query({ name })).state;
  } catch { return 'unknown'; }
}

/** Какие устройства есть (без запроса доступа список может быть без названий — нам нужны только виды). */
export async function listDevices() {
  try {
    const d = await navigator.mediaDevices.enumerateDevices();
    return { known: true, mic: d.some((x) => x.kind === 'audioinput'), cam: d.some((x) => x.kind === 'videoinput'), cams: d.filter((x) => x.kind === 'videoinput').length };
  } catch { return { known: false, mic: true, cam: true, cams: 0 }; }
}

/**
 * Проверка перед звонком. Ничего не включает. Возвращает { ok: true } или { ok: false, code, device }.
 * Если разрешение уже явно запрещено или устройства точно нет — не мучаем пользователя запросом, а сразу объясняем.
 */
export async function preflight(video) {
  const sup = supportIssue();
  if (sup) return { ok: false, code: sup, device: 'mic' };
  if (!navigator.onLine) return { ok: false, code: 'NETWORK_ERROR', device: 'mic' };
  const [mic, cam, dev] = await Promise.all([permissionState('microphone'), video ? permissionState('camera') : 'unknown', listDevices()]);
  if (mic === 'denied') return { ok: false, code: 'MIC_PERMISSION_DENIED', device: 'mic', state: mic };
  if (dev.known && !dev.mic) return { ok: false, code: 'DEVICE_NOT_FOUND', device: 'mic' };
  return { ok: true, mic, cam, devices: dev, videoDenied: video && cam === 'denied', noCamera: video && dev.known && !dev.cam };
}

/** DOMException getUserMedia → код диагностики. */
export function classifyMediaError(e, device = 'mic') {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'PermissionDeniedError' || n === 'SecurityError') return device === 'camera' ? 'CAMERA_PERMISSION_DENIED' : 'MIC_PERMISSION_DENIED';
  if (n === 'NotFoundError' || n === 'DevicesNotFoundError' || n === 'OverconstrainedError') return 'DEVICE_NOT_FOUND';
  if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return 'DEVICE_BUSY';
  if (n === 'TypeError') return 'UNSUPPORTED_BROWSER';
  return 'MEDIA_ERROR';
}

/**
 * Получить локальный поток. Должна вызываться из обработчика действия пользователя.
 * Видеозвонок без доступной камеры не срывается: переходим на аудио и сообщаем об этом (cameraIssue).
 * Без микрофона звонка нет — бросаем CallError с понятным кодом.
 * @returns {{ stream: MediaStream, video: boolean, cameraIssue: string|null }}
 */
export async function acquireMedia(video, { facingMode } = {}) {
  const vconf = video ? { width: { ideal: 1280 }, height: { ideal: 720 }, ...(facingMode ? { facingMode } : {}) } : false;
  let stream; let cameraIssue = null; let hasVideo = !!video;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: vconf });
  } catch (e1) {
    if (!video) throw new CallError(classifyMediaError(e1, 'mic'), 'mic', e1);
    // видео не вышло — выясняем, виновата камера или микрофон
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      hasVideo = false;
      cameraIssue = classifyMediaError(e1, 'camera');
    } catch (e2) {
      throw new CallError(classifyMediaError(e2, 'mic'), 'mic', e2);
    }
  }
  const a = stream.getAudioTracks()[0];
  if (!a || a.readyState !== 'live' || a.muted === true && (await new Promise((r) => setTimeout(() => r(a.muted), 1200)))) {
    // разрешение есть, но дорожка мертва или «заглушена» на уровне устройства/системы
    stream.getTracks().forEach((x) => x.stop());
    throw new CallError('MIC_NOT_WORKING', 'mic');
  }
  return { stream, video: hasVideo, cameraIssue };
}

// ---------- обучение ----------
const STEPS = (env, device) => {
  const dev = device === 'camera' ? t('Камера') : t('Микрофон');
  const where = {
    desktop: {
      Chrome: t('Нажмите на значок замка (или настроек) слева от адреса сайта → «Настройки сайта» → найдите «{dev}» → выберите «Разрешить».', { dev }),
      Edge: t('Нажмите на значок замка слева от адреса сайта → «Разрешения для этого сайта» → «{dev}» → «Разрешить».', { dev }),
      Firefox: t('Нажмите на значок слева от адреса сайта → рядом с «{dev}» уберите блокировку (крестик) → обновите страницу.', { dev }),
      Safari: t('В меню Safari выберите «Настройки для этого сайта» → «{dev}» → «Разрешить».', { dev }),
      other: t('Откройте настройки сайта в вашем браузере (значок слева от адреса) → «{dev}» → «Разрешить».', { dev }),
    },
    android: {
      Chrome: t('Нажмите на значок слева от адреса сайта (или ⋮ → «Настройки сайта») → «Разрешения» → «{dev}» → «Разрешить». Если пункта нет — Настройки телефона → Приложения → ваш браузер → Разрешения.', { dev }),
      other: t('Откройте настройки сайта в браузере → «Разрешения» → «{dev}» → «Разрешить». Если не помогло: Настройки телефона → Приложения → ваш браузер → Разрешения → «{dev}».', { dev }),
    },
    ios: {
      Safari: t('Нажмите «аА» в адресной строке → «Настройки веб-сайта» → «{dev}» → «Разрешить». Если не помогло: Настройки iPhone → Safari → «{dev}» → «Спрашивать» или «Разрешить».', { dev }),
      other: t('Откройте Настройки iPhone → прокрутите до вашего браузера → включите «{dev}». Затем вернитесь сюда и обновите страницу.', { dev }),
    },
  };
  const w = where[env.os];
  const detail = w[env.browser] || w.other;
  return [
    { icon: device === 'camera' ? 'video' : 'mic', title: t('Нажмите «Разрешить»'), text: t('Когда браузер спросит доступ к {dev}, нажмите «Разрешить».', { dev: device === 'camera' ? t('камере') : t('микрофону') }), art: 'prompt' },
    { icon: 'block', title: t('Если нажали «Запретить» — не страшно'), text: t('Сайт не может сам отменить запрет: так устроена защита браузера. Но вы можете включить доступ вручную в настройках.'), art: 'blocked' },
    { icon: 'gear', title: t('Откройте настройки сайта'), text: detail, art: 'lock' },
    { icon: 'check', title: t('Вернитесь и проверьте'), text: t('Вернитесь в GameVault Messenger и нажмите «Проверить ещё раз». Иногда нужно обновить страницу.'), art: 'retry' },
  ];
};

function art(kind) {
  const b = (cls, txt) => h('span', { class: `cha-b ${cls}`, text: txt });
  if (kind === 'prompt') return h('div', { class: 'cha cha-prompt', 'aria-hidden': 'true' }, h('div', { class: 'cha-t', text: t('Сайт запрашивает доступ к микрофону') }), h('div', { class: 'cha-r' }, b('ok', t('Разрешить')), b('no', t('Запретить'))));
  if (kind === 'blocked') return h('div', { class: 'cha cha-blocked', 'aria-hidden': 'true' }, icon('micoff', 'ico'), h('span', { text: t('Доступ запрещён') }));
  if (kind === 'lock') return h('div', { class: 'cha cha-lock', 'aria-hidden': 'true' }, icon('lock', 'ico'), h('span', { class: 'cha-url', text: 'game-store…onrender.com' }), icon('gear', 'ico'));
  return h('div', { class: 'cha cha-retry', 'aria-hidden': 'true' }, b('ok', t('Проверить ещё раз')));
}

/** Проверка по кнопке: это действие пользователя, поэтому можно ненадолго запросить доступ и сразу выключить. */
export async function recheck(device = 'mic') {
  const sup = supportIssue();
  if (sup) return { ok: false, code: sup, device };
  const state = await permissionState(device === 'camera' ? 'camera' : 'microphone');
  if (state === 'denied') return { ok: false, code: device === 'camera' ? 'CAMERA_PERMISSION_DENIED' : 'MIC_PERMISSION_DENIED', device };
  try {
    const st = await navigator.mediaDevices.getUserMedia(device === 'camera' ? { video: true } : { audio: true });
    const tr = st.getTracks()[0];
    const live = tr && tr.readyState === 'live' && tr.muted !== true;
    st.getTracks().forEach((x) => x.stop()); // сразу выключаем: проверка не должна оставлять устройство включённым
    return live ? { ok: true, device } : { ok: false, code: 'MIC_NOT_WORKING', device };
  } catch (e) { return { ok: false, code: classifyMediaError(e, device), device }; }
}

/**
 * Пошаговый экран «Как разрешить доступ». onRetryOk вызывается, когда проверка прошла (например, чтобы позвонить ещё раз).
 * Можно закрыть в любой момент («Пропустить»); повторно открывается из Настроек → Уведомления и звонки.
 */
export function openAccessHelp({ device = 'mic', code = null, onRetryOk = null } = {}) {
  const env = detectEnv();
  let platform = env.os; let step = 0;
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const card = h('div', { class: 'chs-card' });
  const dots = h('div', { class: 'chs-dots', 'aria-hidden': 'true' });
  const result = h('div', { class: 'hint chs-res', 'aria-live': 'polite' });
  const head = h('p', { class: 'hint', text: code ? describe(code, device).text : t('Подробная инструкция: что делать, если браузер не даёт доступ.') });
  const meta = h('p', { class: 'hint', text: t('Определено: {b}, {o}', { b: env.browser, o: { desktop: t('компьютер'), android: 'Android', ios: 'iPhone / iPad' }[env.os] }) });

  const draw = () => {
    const e = { ...env, os: platform };
    if (platform !== env.os) e.browser = 'other';
    const steps = STEPS(e, device);
    clear(tabs).append(...[['desktop', t('Компьютер')], ['android', 'Android'], ['ios', 'iPhone']].map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(platform === k), onclick: () => { platform = k; draw(); } }, l)));
    const s = steps[step];
    clear(card).append(h('div', { class: 'chs-n', text: String(step + 1) }), h('div', { class: 'chs-b' }, h('h3', {}, icon(s.icon, 'ico'), ' ', s.title), h('p', { text: s.text }), art(s.art)));
    clear(dots).append(...steps.map((_, i) => h('i', { class: i === step ? 'on' : '' })));
  };
  const go = (d) => () => { step = Math.max(0, Math.min(3, step + d)); draw(); };
  const check = async (e) => {
    const b = e.currentTarget; b.disabled = true; result.className = 'hint chs-res'; result.textContent = t('Проверяем…');
    const r = await recheck(device);
    b.disabled = false;
    if (r.ok) { result.className = 'hint chs-res ok'; result.textContent = t('Всё в порядке: доступ есть, устройство работает.'); toast(t('Доступ разрешён')); onRetryOk?.(); }
    else { result.className = 'hint chs-res bad'; result.textContent = describe(r.code, device).text; }
  };
  draw();
  const m = modal({
    title: t('Как разрешить доступ'),
    wide: true,
    body: h('div', { class: 'stack chs' }, head, meta, tabs, card, dots, h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn sec small', onclick: go(-1) }, t('Назад')), h('button', { type: 'button', class: 'btn sec small', onclick: go(1) }, t('Дальше')),
      h('span', { class: 'grow' }), h('button', { type: 'button', class: 'btn', onclick: check }, t('Проверить ещё раз'))), result,
      h('p', { class: 'hint', text: t('GameVault Messenger не включает микрофон сам и не записывает звонки. Доступ нужен только пока идёт разговор.') })),
    actions: [{ label: t('Пропустить обучение'), kind: 'sec' }],
  });
  return m;
}

/** Показать ошибку звонка: понятное окно (для разрешений — с кнопкой «Как разрешить доступ»), для остальных — уведомление. */
export function showCallError(code, { device = 'mic', onRetryOk = null } = {}) {
  const d = describe(code, device);
  if (!d.help) { toast(d.text, { error: true, ms: 7000 }); return null; }
  return modal({
    title: t('Не удалось начать звонок'),
    body: h('div', { class: 'stack' }, h('p', { text: d.text }), h('p', { class: 'hint', text: t('Браузер или устройство блокирует доступ. Это можно изменить только в настройках — мы покажем как.') })),
    actions: [
      { label: t('Закрыть'), kind: 'sec' },
      { label: t('Как разрешить доступ'), onClick: () => { openAccessHelp({ device, code, onRetryOk }); } },
    ],
  });
}

/** Короткое пояснение перед самым первым запросом доступа (можно пропустить, повторно — в настройках). */
export function firstCallPrimer(device = 'mic') {
  if (prefs.get('callHelpSeen', '0') === '1') return Promise.resolve(true);
  return new Promise((res) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; prefs.set('callHelpSeen', '1'); res(v); } };
    modal({
      title: t('Перед первым звонком'),
      body: h('div', { class: 'stack' }, h('p', { text: t('Сейчас браузер спросит доступ к микрофону. Нажмите «Разрешить» — без этого собеседник вас не услышит.') }),
        h('p', { class: 'hint', text: t('Если случайно нажмёте «Запретить» — вернуть доступ можно в настройках сайта, мы подскажем как.') })),
      onClose: () => fin(false),
      actions: [
        { label: t('Пропустить обучение'), kind: 'sec', onClick: () => fin(true) },
        { label: t('Показать инструкцию'), kind: 'sec', onClick: () => { fin(false); openAccessHelp({ device }); } },
        { label: t('Продолжить'), onClick: () => fin(true) },
      ],
    });
  });
}
