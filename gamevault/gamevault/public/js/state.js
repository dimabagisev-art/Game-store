// Общее состояние приложения: текущий пользователь и публичная конфигурация.
export const state = { user: null, config: { siteName: 'GameVault', turnstileSiteKey: null } };

const listeners = new Set();
export const onUserChange = (fn) => listeners.add(fn);
export function setUser(user) {
  state.user = user;
  for (const fn of listeners) fn(user);
}

export const isAdmin = () => state.user?.role === 'admin';
export const canPublish = () =>
  !!state.user && (state.user.role === 'admin' || (state.user.role === 'publisher' && state.user.publisher?.status === 'approved'));

export const STORES = [
  ['steam', 'Steam'],
  ['gog', 'GOG'],
  ['epic', 'Epic Games Store'],
  ['itch', 'itch.io'],
  ['humble', 'Humble Store'],
  ['ubisoft', 'Ubisoft Store'],
  ['ea', 'EA'],
  ['battlenet', 'Battle.net'],
  ['msstore', 'Microsoft Store'],
  ['official', 'Официальный сайт'],
];
