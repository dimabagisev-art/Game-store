export class ApiError extends Error {
  constructor(status, message, field) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

/** Запрос к API. Бросает ApiError с понятным русским сообщением. */
export async function api(method, path, body) {
  const headers = { 'X-Requested-With': 'gamevault', Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'Нет соединения с сервером. Проверьте интернет и попробуйте ещё раз.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch { /* пустой или не-JSON ответ */ }
  if (!res.ok) {
    const fallback = res.status >= 500 ? 'Ошибка сервера. Попробуйте позже.' : 'Не удалось выполнить запрос.';
    throw new ApiError(res.status, data?.error || fallback, data?.field);
  }
  return data;
}

export const qs = (obj) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== '' && v != null && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? '?' + s : '';
};
