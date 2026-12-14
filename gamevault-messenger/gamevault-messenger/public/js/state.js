// Общее состояние приложения и простая шина событий для перерисовки.
export const S = {
  me: null,
  config: null,
  keystore: null,
  messenger: null,
  convs: new Map(), // id -> представление чата с сервера
  users: new Map(), // id -> публичный профиль (кэш)
  threads: new Map(), // convId -> { entries, hasMore, loaded, loading }
  activeId: null,
  tab: 'all',
  typing: new Map(), // convId -> Map(userId -> timeoutId)
  ws: null,
  wsUp: false,
  keyState: 'ready', // ready | restore_needed
  trust: new Map(), // userId -> { state, keyId } — кэш состояния доверия к ключам
};
const bus = new EventTarget();
export const on = (name, fn) => { bus.addEventListener(name, fn); return () => bus.removeEventListener(name, fn); };
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

export const prefs = {
  get(k, d) { try { const v = localStorage.getItem('gvm.' + k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gvm.' + k, v); } catch { /* ignore */ } },
};
export function applyPrefs() {
  const theme = prefs.get('theme', 'system');
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  const fs = { s: 13, m: 15, l: 17, xl: 19 }[prefs.get('font', 'm')] || 15;
  document.documentElement.style.setProperty('--fs', fs + 'px');
}
