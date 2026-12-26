import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bool = (v, def = false) => (v == null || v === '' ? def : /^(1|true|yes|on)$/i.test(String(v)));

/**
 * Вся конфигурация — из переменных окружения (на Render: Environment → Add variable).
 * Параметр overrides нужен только тестам.
 */
export function loadConfig(overrides = {}) {
  const env = process.env;
  const isProd = env.NODE_ENV === 'production';

  const cfg = {
    isProd,
    phoneRequired:bool(env.REQUIRE_PHONE_VERIFICATION),
    sms:{account:env.TWILIO_ACCOUNT_SID,token:env.TWILIO_AUTH_TOKEN,service:env.TWILIO_VERIFY_SERVICE_SID},
    siteName: 'GameVault Messenger',
    port: Number(env.PORT) || 3000,
    siteUrl: (env.SITE_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
    trustProxy: env.TRUST_PROXY ?? '1',
    // Срок хранения технических данных (IP, устройства, сеансы, антиспам-метки), дней. Для юридических страниц и автоочистки.
    retentionDays: Math.max(1, Number(env.DATA_RETENTION_DAYS) || 90),
    // Срок хранения (зашифрованных) сообщений и файлов, дней. 0 — не удалять автоматически.
    messageRetentionDays: env.MESSAGE_RETENTION_DAYS == null || env.MESSAGE_RETENTION_DAYS === '' ? 90 : Math.max(0, Math.floor(Number(env.MESSAGE_RETENTION_DAYS)) || 0),
    // Контакт для обращений по данным и жалоб правообладателей (необязательно; показывается в политике)
    contactEmail: (env.CONTACT_EMAIL || '').trim(),
    // Оператор (контролер) персональных данных: имя/название, показывается в политике (необязательно)
    operatorName: (env.OPERATOR_NAME || '').trim(),

    databaseUrl: env.DATABASE_URL || '',
    databaseSsl: env.DATABASE_SSL == null || env.DATABASE_SSL === '' ? null : bool(env.DATABASE_SSL),
    sqlitePath: env.SQLITE_PATH || path.join(ROOT, 'data', 'messenger.db'),
    allowSqliteInProd: bool(env.ALLOW_SQLITE_IN_PROD),

    secret: env.SECRET || (isProd ? '' : 'dev-only-secret-change-me'),

    adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD || '',
    adminUsername: env.ADMIN_USERNAME || 'admin',

    // Cloudflare Turnstile (необязательно)
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    turnstileSecret: env.TURNSTILE_SECRET_KEY || '',

    // Почта. Любой из вариантов (все необязательны):
    //   SMTP_URL=smtps://user:pass@smtp.example.com:465   — любой SMTP (Brevo, Mailgun, Gmail и т.п.)
    //   RESEND_API_KEY=re_...                             — сервис Resend
    //   MAIL_FROM="GameVault <no-reply@your-domain>"
    // Без почты подтверждение email и восстановление пароля по письму недоступны:
    // регистрация активируется сразу, а ссылку на сброс пароля выдаёт администратор.
    smtpUrl: env.SMTP_URL || '',
    resendKey: env.RESEND_API_KEY || '',
    mailFrom: env.MAIL_FROM || 'GameVault Messenger <no-reply@localhost>',
    mailTransport: env.MAIL_TRANSPORT || '', // 'memory' — только для тестов

    session: {
      cookieName: isProd ? '__Host-gvm' : 'gvm',
      ttlMs: 30 * 24 * 3600 * 1000,
    },
    bcryptCost: Number(env.BCRYPT_COST) || (isProd ? 12 : 11),

    bot: { formTokenMinAgeMs: 2500, formTokenMaxAgeMs: 6 * 3600 * 1000 },

    limits: {
      api: { windowMs: 60_000, limit: 600 },
      login: { windowMs: 15 * 60_000, limit: 20 },
      register: { windowMs: 60 * 60_000, limit: 8 },
      mail: { windowMs: 60 * 60_000, limit: 6 }, // письма: повторная отправка, «забыл пароль»
      send: { windowMs: 60_000, limit: 120 }, // отправка сообщений
      upload: { windowMs: 60 * 60_000, limit: 80 },
      search: { windowMs: 60_000, limit: 40 },
      report: { windowMs: 60 * 60_000, limit: 10 },
      keys: { windowMs: 60 * 60_000, limit: 30 },
    },
    lockout: { maxFails: 5, lockMs: 10 * 60_000 },

    // Файлы: шифруются на устройстве и хранятся в базе данных.
    maxUploadMb: Math.min(15, Math.max(1, Number(env.MAX_UPLOAD_MB) || 8)),
    userQuotaMb: Number(env.USER_QUOTA_MB) || 100,
    maxAvatarKb: 120,

    // Web Push. Ключи VAPID можно задать переменными, иначе сервер создаст их один раз и сохранит в базе (таблица push_vapid).
    push: {
      publicKey: env.VAPID_PUBLIC_KEY || '',
      privateKey: env.VAPID_PRIVATE_KEY || '',
      subject: env.VAPID_SUBJECT || env.RENDER_EXTERNAL_URL || 'mailto:admin@gamevault.example',
      extraHosts: [],
    },

    // Звонки (WebRTC). TURN нужен, если собеседники за строгими NAT; свой сервер или платный сервис — необязательно.
    ice: {
      stun: (env.STUN_URLS || 'stun:stun.l.google.com:19302').split(',').map((s) => s.trim()).filter(Boolean),
      turnUrls: (env.TURN_URLS || '').split(',').map((s) => s.trim()).filter(Boolean),
      turnUsername: env.TURN_USERNAME || '',
      turnCredential: env.TURN_CREDENTIAL || '',
    },
  };

  for (const [k, v] of Object.entries(overrides)) {
    cfg[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof cfg[k] === 'object' ? { ...cfg[k], ...v } : v;
  }

  cfg.mailEnabled = !!(cfg.smtpUrl || cfg.resendKey || cfg.mailTransport === 'memory');
  // Подтверждение email включается автоматически, когда настроена почта (можно переопределить REQUIRE_EMAIL_VERIFICATION)
  if (overrides.requireEmailVerification === undefined) {
    cfg.requireEmailVerification = bool(env.REQUIRE_EMAIL_VERIFICATION, cfg.mailEnabled);
  }
  return cfg;
}

export function assertProductionConfig(cfg) {
  const problems = [];
  if (cfg.isProd && !cfg.secret) problems.push('Не задана переменная SECRET (любая длинная случайная строка).');
  if (cfg.isProd && cfg.secret && cfg.secret.length < 24) problems.push('SECRET слишком короткий (нужно от 24 символов).');
  if (cfg.isProd && !cfg.databaseUrl && !cfg.allowSqliteInProd) {
    problems.push(
      'Не задана переменная DATABASE_URL. Файловая система Render временная — SQLite потеряет данные при каждом перезапуске. ' +
        'Подключите PostgreSQL (см. README) или, если вы точно знаете зачем, задайте ALLOW_SQLITE_IN_PROD=true.'
    );
  }
  if (cfg.requireEmailVerification && !cfg.mailEnabled) {
    problems.push('REQUIRE_EMAIL_VERIFICATION=true, но почта не настроена (SMTP_URL или RESEND_API_KEY).');
  }
  if(cfg.phoneRequired && (!/^AC[0-9a-f]{32}$/i.test(cfg.sms.account)||!cfg.sms.token||!/^VA[0-9a-f]{32}$/i.test(cfg.sms.service)))
    problems.push('REQUIRE_PHONE_VERIFICATION requires Twilio Verify credentials.');
  if (problems.length) throw new Error('Ошибка конфигурации:\n - ' + problems.join('\n - '));
}
