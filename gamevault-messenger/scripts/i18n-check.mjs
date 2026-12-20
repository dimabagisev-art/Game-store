// Проверка полноты переводов: все русские строки интерфейса (t('…')) и сообщения сервера должны быть в словарях en и uk.
// Запуск: node scripts/i18n-check.mjs            — отчёт, код 1 при пропусках
//         node scripts/i18n-check.mjs --dump DIR — записать списки недостающих ключей в DIR/missing-<lang>.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
// Служебные строки (логи, SQL, конфигурация, служебные списки паролей) пользователю не показываются
const IGNORE = (k) => /^\[(audit|sessions|pg|ws|maintenance|turnstile)\]|^INSERT |SECRET|DATABASE_URL|REQUIRE_EMAIL|Ошибка конфигурации|^(е|йцукенгшщ|пароль123)$|: $|^\$1=|^\[(данные|eventlog)|^просмотр |^проверка целостности журналов/.test(k);
const CYR = /[А-Яа-яЁёІіЇїЄєҐґ]/;
const unesc = (s) => s.replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n');

export function clientKeys() {
  const keys = new Set();
  for (const f of walk(path.join(root, 'public/js')).filter((x) => x.endsWith('.js') && !/i18n-/.test(x))) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?<![\w.$])t\(\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) if (CYR.test(m[2]) && !m[2].includes('${')) keys.add(unesc(m[2]));
  }
  return keys;
}
export function serverKeys() {
  const keys = new Set(); const dynamic = new Set();
  for (const f of walk(path.join(root, 'server')).filter((x) => x.endsWith('.js') && !/(mailer|index|seed)\.js$/.test(x))) {
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line) || !CYR.test(line)) return;
      const code = line.replace(/\s\/\/ .*$/, '');
      for (const m of code.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
        if (!CYR.test(m[2])) continue;
        const s = unesc(m[2]);
        if (m[1] === '`' && s.includes('${')) dynamic.add(`${path.relative(root, f)}:${i + 1}: ${s}`);
        else keys.add(s);
      }
    });
  }
  return { keys, dynamic };
}
async function dict(lang) { return (await import('../public/js/i18n.js')).LANGUAGES.find(l=>l.code === lang).dict; }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const c = clientKeys(); const { keys: s, dynamic } = serverKeys();
  const { PATTERNS } = await import('../public/js/i18n-patterns.js');
  const all = new Set([...[...c, ...s].filter((k) => !IGNORE(k)), ...PATTERNS.map((p) => p[1])]);
  const dynamicLeft = [...dynamic].filter((d) => !PATTERNS.some(([re]) => re.test(d.split(': ').slice(1).join(': ').replace(/\$\{[^}]*\}/g, '1'))));
  let bad = 0;
  const dump = process.argv.includes('--dump') ? process.argv[process.argv.indexOf('--dump') + 1] : null;
  if (dump) fs.mkdirSync(dump, { recursive: true });
  for (const lang of ['en', 'uk']) {
    const d = await dict(lang);
    const miss = [...all].filter((k) => !(k in d));
    const stale = Object.keys(d).filter((k) => !all.has(k));
    console.log(`${lang}: ключей ${all.size}, переведено ${all.size - miss.length}, не хватает ${miss.length}, лишних ${stale.length}`);
    if (miss.length && !dump) console.log(miss.slice(0, 15).map((k) => '  - ' + k).join('\n'));
    if (dump) fs.writeFileSync(path.join(dump, `missing-${lang}.json`), JSON.stringify(miss, null, 1));
    // одинаковые плейсхолдеры в оригинале и переводе
    for (const k of Object.keys(d)) {
      const a = (k.match(/\{\w+\}/g) || []).sort().join(), b = (String(d[k]).match(/\{\w+\}/g) || []).sort().join();
      if (all.has(k) && a !== b) { console.log(`  плейсхолдеры не совпадают [${lang}]: ${k}`); bad++; }
    }
    bad += miss.length;
  }
  if (dynamic.size) console.log(`\nДинамические сообщения сервера (нужны шаблоны в i18n-patterns.js): ${dynamic.size}`);
  if (dump) fs.writeFileSync(path.join(dump, 'dynamic.txt'), [...dynamic].join('\n'));
  process.exit(bad ? 1 : 0);
}
