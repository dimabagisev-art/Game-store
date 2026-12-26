// Обёртка над fetch: единый формат ошибок, заголовок CSRF, работа с бинарными данными.
import { tr } from './i18n.js';
export class ApiError extends Error {
  constructor(status, data) {
    super(tr(data?.error || `Ошибка ${status}`));
    this.status = status;
    this.code = data?.code;
    this.field = data?.field;
    this.data = data || {};
  }
}
const H = { 'X-Requested-With': 'gamevault' };

async function parse(r) {
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json().catch(() => ({})) : null;
}

export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? H : { ...H, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, { error: 'Нет соединения с сервером.', code: 'offline' });
  }
  const data = await parse(r);
  if(r.status===503 && data?.code==='site_closed') location.replace('/');
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const patch = (p, b = {}) => api('PATCH', p, b);
export const del = (p, b) => api('DELETE', p, b);

export async function upload(path, bytes, method = 'POST') {
  let r;
  try {
    r = await fetch('/api' + path, { method, credentials: 'same-origin', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: bytes });
  } catch {
    throw new ApiError(0, { error: 'Нет соединения с сервером.', code: 'offline' });
  }
  const data = await parse(r);
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}
export async function download(path) {
  const r = await fetch('/api' + path, { credentials: 'same-origin', headers: H });
  if (!r.ok) throw new ApiError(r.status, await parse(r));
  return new Uint8Array(await r.arrayBuffer());
}

/** Адаптер для createMessenger() из messaging.js. */
export const messengerApi = { json: api, upload: (p, b) => upload(p, b), download };
