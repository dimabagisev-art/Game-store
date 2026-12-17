import { HttpError, bad, nowIso } from './util.js';

/**
 * Генератор изображений. Провайдер подключается ТОЛЬКО через переменные окружения на сервере (ключ никогда не попадает в браузер):
 *   IMAGEGEN_PROVIDER = none (по умолчанию) | openai   — «openai» означает любой сервис с OpenAI-совместимым эндпоинтом POST {URL}/images/generations
 *   IMAGEGEN_URL      — базовый URL (например https://api.openai.com/v1)
 *   IMAGEGEN_KEY      — секретный ключ
 *   IMAGEGEN_MODEL    — имя модели
 *   IMAGEGEN_DAILY_LIMIT — генераций в сутки на всё приложение (по умолчанию 30), IMAGEGEN_USER_DAILY — на сотрудника (по умолчанию 10)
 *   IMAGEGEN_COST_CENTS — оценка стоимости одной картинки (для учёта расходов; по умолчанию 4)
 * Без настройки провайдера генерация честно отвечает «не подключено». Платный сервис не подключается без вашего решения.
 * Заменить провайдера: добавьте функцию в PROVIDERS ниже — остальной код не меняется.
 */
const STYLES = ['cartoon', 'glossy-3d', 'pixel', 'neon', 'watercolor', 'flat', 'sticker'];
const PALETTES = ['aurora', 'sunset', 'ocean', 'candy', 'mono', 'gold', 'toxic'];
const THEMES = ['space', 'fantasy', 'cyber', 'nature', 'gaming', 'animals', 'food', 'abstract'];
export const GEN_OPTIONS = { styles: STYLES, palettes: PALETTES, themes: THEMES };

const PROVIDERS = {
  async openai({ cfg, prompt, n }) {
    const r = await fetch(`${cfg.url.replace(/\/$/, '')}/images/generations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({ model: cfg.model, prompt, n, size: '512x512', response_format: 'b64_json' }), signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) throw new HttpError(502, `Провайдер изображений вернул ошибку (${r.status}).`);
    const j = await r.json();
    return (j.data || []).map((d) => Buffer.from(d.b64_json || '', 'base64')).filter((b) => b.length > 100);
  },
};

export function createImageGen({ db, env = process.env, saveImage }) {
  const cfg = { provider: (env.IMAGEGEN_PROVIDER || 'none').toLowerCase(), url: env.IMAGEGEN_URL || '', key: env.IMAGEGEN_KEY || '', model: env.IMAGEGEN_MODEL || '',
    daily: Number(env.IMAGEGEN_DAILY_LIMIT) || 30, userDaily: Number(env.IMAGEGEN_USER_DAILY) || 10, cost: Number(env.IMAGEGEN_COST_CENTS) || 4 };
  const configured = () => !!PROVIDERS[cfg.provider] && !!cfg.url && !!cfg.key && !!cfg.model;
  async function status(userId) {
    const day = new Date(Date.now() - 86400e3).toISOString();
    const a = await db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(cost_cents), 0) AS c FROM image_generations WHERE created_at >= ? AND status = 'ok'`, [day]);
    const u = userId ? await db.get(`SELECT COUNT(*) AS n FROM image_generations WHERE user_id = ? AND created_at >= ? AND status = 'ok'`, [userId, day]) : { n: 0 };
    return { configured: configured(), provider: configured() ? cfg.provider : 'none', model: configured() ? cfg.model : null, options: GEN_OPTIONS, limits: { daily: cfg.daily, perUser: cfg.userDaily }, used24h: Number(a.n), spent24hCents: Number(a.c), usedByMe24h: Number(u.n),
      note: configured() ? null : 'Провайдер генерации не подключён. Задайте IMAGEGEN_PROVIDER, IMAGEGEN_URL, IMAGEGEN_KEY и IMAGEGEN_MODEL на сервере. Пока можно загружать свои картинки и использовать локальный «NFT-стилизатор» (превращает фото в карточку с рамкой, фоном и эффектами прямо в браузере).' };
  }
  async function generate(userId, { prompt, style, theme, palette, n = 1 }) {
    if (!configured()) throw new HttpError(503, 'Провайдер генерации изображений не подключён. Загрузите свою картинку или воспользуйтесь локальным NFT-стилизатором.', undefined, 'provider_not_configured');
    prompt = String(prompt ?? '').trim();
    if (prompt.length < 3 || prompt.length > 300) throw bad('Описание: от 3 до 300 символов.', 'prompt');
    n = Math.min(Math.max(Number(n) || 1, 1), 4);
    const st = await status(userId);
    if (st.used24h + n > cfg.daily) throw new HttpError(429, 'Достигнут общий суточный лимит генераций.', undefined, 'limit');
    if (st.usedByMe24h + n > cfg.userDaily) throw new HttpError(429, 'Достигнут ваш суточный лимит генераций.', undefined, 'limit');
    const full = [prompt, STYLES.includes(style) ? `style: ${style}` : '', THEMES.includes(theme) ? `theme: ${theme}` : '', PALETTES.includes(palette) ? `palette: ${palette}` : '', 'single centered collectible item, plain background, no text'].filter(Boolean).join(', ');
    let bufs = [];
    try { bufs = await PROVIDERS[cfg.provider]({ cfg, prompt: full, n }); }
    catch (e) { await db.run(`INSERT INTO image_generations (user_id, provider, prompt, style, n, status, cost_cents, error, created_at) VALUES (?, ?, ?, ?, ?, 'error', 0, ?, ?)`, [userId, cfg.provider, prompt, style || null, n, String(e.message).slice(0, 200), nowIso()]); throw e instanceof HttpError ? e : new HttpError(502, 'Не удалось получить изображение от провайдера.'); }
    const ids = [];
    for (const b of bufs.slice(0, n)) ids.push(await saveImage(userId, b, 'generated', prompt));
    await db.run(`INSERT INTO image_generations (user_id, provider, prompt, style, n, status, cost_cents, created_at) VALUES (?, ?, ?, ?, ?, 'ok', ?, ?)`, [userId, cfg.provider, prompt, style || null, ids.length, cfg.cost * ids.length, nowIso()]);
    return ids;
  }
  return { status, generate, configured };
}
