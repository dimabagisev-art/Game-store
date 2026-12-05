// Интерфейс на русском и английском. Ключ — русская строка; для английского ищем перевод в словаре, иначе показываем как есть.
import { EN } from './i18n-en.js';

let lang = 'ru';
export const getLang = () => lang;
export function setLang(l) {
  lang = l === 'en' ? 'en' : 'ru';
  document.documentElement.lang = lang;
}
export function detectLang() {
  try {
    const saved = localStorage.getItem('gvm.lang');
    if (saved === 'ru' || saved === 'en') return saved;
  } catch { /* хранилище недоступно */ }
  return /^(ru|uk|be)/i.test(navigator.language || '') ? 'ru' : 'en';
}
/** t('Привет, {name}', { name }) */
export function t(s, vars) {
  let out = lang === 'en' ? EN[s] ?? s : s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return out;
}
export function plural(n, [one, few, many]) {
  if (lang === 'en') return n === 1 ? one : many;
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
