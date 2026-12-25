// Интерфейс на украинском, русском и английском. Ключ — русская строка из кода (исходный язык);
// для остальных языков ищем перевод в словаре, иначе показываем как есть.
// Чтобы добавить язык: создайте i18n-xx.js со словарём и добавьте запись в LANGUAGES (и код в server/routes/auth.js LANGS).
import { extraDictionary } from './i18n-arena.js';
import { extraDictionary as extraV18 } from './i18n-v18.js';
import { EN } from './i18n-en.js';
import { UK } from './i18n-uk.js';
import { PATTERNS } from './i18n-patterns.js';

export const LANGUAGES = [
  { code: 'uk', name: 'Українська', flag: '🇺🇦', locale: 'uk-UA', dict: { ...UK,...extraDictionary('uk'),...extraV18('uk') } },
  { code: 'ru', name: 'Русский', flag: '', locale: 'ru-RU', dict: null },
  { code: 'en', name: 'English', flag: '🇬🇧', locale: 'en-GB', dict: { ...EN,...extraDictionary('en'),...extraV18('en') } },
];
const BY = Object.fromEntries(LANGUAGES.map((l) => [l.code, l]));
export const isLang = (l) => typeof l === 'string' && l in BY;

let lang = 'ru';
export const getLang = () => lang;
export const getLocale = () => BY[lang].locale;
export function setLang(l) {
  lang = isLang(l) ? l : 'ru';
  document.documentElement.lang = lang;
  try { localStorage.setItem('gvm.lang', lang); } catch { /* хранилище недоступно */ }
}
/** Язык при первом визите: сохранённый выбор, иначе язык браузера (uk/ru/en), иначе английский. */
export function detectLang() {
  try {
    const saved = localStorage.getItem('gvm.lang');
    if (isLang(saved)) return saved;
  } catch { /* хранилище недоступно */ }
  for (const l of navigator.languages?.length ? navigator.languages : [navigator.language || '']) {
    const c = String(l).toLowerCase().slice(0, 2);
    if (isLang(c)) return c;
    if (c === 'be') return 'ru';
  }
  return 'en';
}
/** t('Привет, {name}', { name }) */
export function t(s, vars) {
  const d = BY[lang].dict;
  let out = d ? d[s] ?? s : s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return out;
}
/** Перевод текста ошибки сервера (сервер отвечает по-русски; ключ — русская фраза или шаблон из i18n-patterns.js). */
export function tr(s) {
  if (lang === 'ru' || typeof s !== 'string') return s;
  const d = BY[lang].dict;
  if (d && d[s]) return d[s];
  for (const [re, key] of PATTERNS) {
    const m = re.exec(s);
    if (m) return t(key, Object.fromEntries(m.slice(1).map((v, i) => [String(i + 1), (d && d[v]) || v])));
  }
  return s;
}
export function plural(n, [one, few, many]) {
  if (lang === 'en') return n === 1 ? one : many;
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
