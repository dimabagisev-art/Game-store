export class HttpError extends Error {
  constructor(status, message, field, code, extra) {
    super(message);
    this.status = status;
    this.field = field;
    if (code) this.code = code;
    if (extra) this.extra = extra;
  }
}
export const bad = (message, field) => new HttpError(400, message, field);

/** Express 4 не ловит ошибки в async-обработчиках сам — оборачиваем. */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', ё: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(input, max = 60) {
  const t = [...String(input).toLowerCase()].map((c) => TRANSLIT[c] ?? c).join('');
  const s = t
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return s || 'item';
}

/** Уникальный slug в таблице (table — только константа из кода, не пользовательский ввод). */
export async function uniqueSlug(db, table, base, excludeId = null) {
  const root = slugify(base);
  for (let i = 1; i < 60; i++) {
    const candidate = i === 1 ? root : `${root}-${i}`;
    const row = await db.get(`SELECT id FROM ${table} WHERE slug = ?`, [candidate]);
    if (!row || (excludeId != null && row.id === excludeId)) return candidate;
  }
  return `${root}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------- Поиск ----------
// SQLite умеет LOWER() только для латиницы, поэтому нормализуем в JS и храним в отдельной колонке search_text.
export const normSearch = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();

const likeEscape = (s) => s.replace(/[\\%_]/g, (m) => '\\' + m);

/** Превращает строку поиска в условия "col LIKE ? ESCAPE '\'" (все слова должны встретиться). */
export function searchClauses(column, q) {
  const terms = normSearch(q).split(' ').filter(Boolean).slice(0, 6);
  return {
    sql: terms.map(() => `${column} LIKE ? ESCAPE '\\'`),
    params: terms.map((t) => `%${likeEscape(t.slice(0, 60))}%`),
  };
}

export function parsePaging(query, { defLimit = 12, maxLimit = 48 } = {}) {
  const page = Math.max(1, Math.min(10_000, parseInt(query.page, 10) || 1));
  const limit = Math.max(1, Math.min(maxLimit, parseInt(query.limit, 10) || defLimit));
  return { page, limit, offset: (page - 1) * limit };
}

export const pageResult = (items, total, { page, limit }) => ({
  items,
  total,
  page,
  pages: Math.max(1, Math.ceil(total / limit)),
});

export const nowIso = () => new Date().toISOString();

export const parseJson = (text, fallback) => {
  try {
    const v = JSON.parse(text);
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
