import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bool = (v, def = false) => (v == null || v === '' ? def : /^(1|true|yes|on)$/i.test(String(v)));

/**
 * Вся конфигурация берётся из переменных окружения (на Render: Environment → Add variable).
 * Параметр overrides нужен только тестам.
 */
export function loadConfig(overrides = {}) {
  const env = process.env;
  const isProd = env.NODE_ENV === 'production';

  const cfg = {
    isProd,
    siteName: 'GameVault',
    port: Number(env.PORT) || 3000,
    // Публичный адрес сайта (для sitemap, canonical, проверки Origin). На Render подставляется автоматически.
    siteUrl: (env.SITE_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
    trustProxy: env.TRUST_PROXY ?? '1',

    databaseUrl: env.DATABASE_URL || '',
    databaseSsl: env.DATABASE_SSL == null || env.DATABASE_SSL === '' ? null : bool(env.DATABASE_SSL),
    sqlitePath: env.SQLITE_PATH || path.join(ROOT, 'data', 'gamevault.db'),
    allowSqliteInProd: bool(env.ALLOW_SQLITE_IN_PROD),

    // Секрет для подписи токенов форм. В продакшене обязателен.
    secret: env.SECRET || (isProd ? '' : 'dev-only-secret-change-me'),

    adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD || '',
    adminUsername: env.ADMIN_USERNAME || 'admin',
    seedDemo: bool(env.SEED_DEMO, !isProd),

    // Cloudflare Turnstile (необязательно, но рекомендуется)
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    turnstileSecret: env.TURNSTILE_SECRET_KEY || '',

    session: {
      cookieName: isProd ? '__Host-gv' : 'gv',
      ttlMs: 14 * 24 * 3600 * 1000,
    },

    // Анти-бот
    bot: {
      formTokenMinAgeMs: 2500, // форма не может быть отправлена быстрее
      formTokenMaxAgeMs: 6 * 3600 * 1000,
    },

    // Ограничения частоты запросов (на один IP)
    limits: {
      api: { windowMs: 60_000, limit: 300 },
      login: { windowMs: 15 * 60_000, limit: 20 },
      register: { windowMs: 60 * 60_000, limit: 8 },
      write: { windowMs: 60 * 60_000, limit: 60 }, // отзывы, новости и т.п.
    },
    lockout: { maxFails: 5, lockMs: 10 * 60_000 },
  };

  for (const [k, v] of Object.entries(overrides)) {
    cfg[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof cfg[k] === 'object' ? { ...cfg[k], ...v } : v;
  }
  return cfg;
}

export function assertProductionConfig(cfg) {
  const problems = [];
  if (cfg.isProd && !cfg.secret) problems.push('Не задана переменная SECRET (любая длинная случайная строка).');
  if (cfg.isProd && cfg.secret && cfg.secret.length < 24) problems.push('SECRET слишком короткий (нужно от 24 символов).');
  if (cfg.isProd && !cfg.databaseUrl && !cfg.allowSqliteInProd) {
    problems.push(
      'Не задана переменная DATABASE_URL. На бесплатном Render файловая система временная — SQLite потеряет все данные при каждом перезапуске. ' +
        'Подключите PostgreSQL (см. README) или, если вы точно знаете зачем, задайте ALLOW_SQLITE_IN_PROD=true.'
    );
  }
  if (problems.length) {
    throw new Error('Ошибка конфигурации:\n - ' + problems.join('\n - '));
  }
}
