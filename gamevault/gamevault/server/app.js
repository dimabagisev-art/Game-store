import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { ROOT } from './config.js';
import { HttpError } from './util.js';
import { csrfGuard, limiter } from './security.js';
import { createSessions } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { publicRoutes } from './routes/public.js';
import { publisherRoutes } from './routes/publisher.js';
import { adminRoutes } from './routes/admin.js';
import { artRoutes } from './art.js';
import { seoRoutes } from './seo.js';

function parseTrustProxy(v) {
  if (v === 'true') return true;
  if (v === 'false' || v === '' || v == null) return false;
  if (/^\d+$/.test(String(v))) return Number(v);
  return v;
}

export async function createApp({ db, cfg }) {
  const app = express();
  const publicDir = path.join(ROOT, 'public');
  const sessions = createSessions({ db, cfg });

  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxy(cfg.trustProxy));

  const turnstile = cfg.turnstileSiteKey ? ['https://challenges.cloudflare.com'] : [];
  app.use(compression());
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'", ...turnstile],
          'style-src': ["'self'"],
          'img-src': ["'self'", 'data:', 'https:'],
          'font-src': ["'self'"],
          'connect-src': ["'self'", ...turnstile],
          'frame-src': turnstile.length ? turnstile : ["'none'"],
          'object-src': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
          ...(cfg.isProd ? { 'upgrade-insecure-requests': [] } : {}),
        },
      },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginEmbedderPolicy: false,
      hsts: cfg.isProd ? { maxAge: 15552000, includeSubDomains: true } : false,
    })
  );

  app.get('/healthz', async (req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  app.use(
    express.static(publicDir, {
      index: false,
      setHeaders: (res, file) => {
        res.setHeader('Cache-Control', /\.(svg|png|ico|jpg|webp|woff2?)$/.test(file) ? 'public, max-age=86400' : 'no-cache');
      },
    })
  );

  app.use('/art', artRoutes({ db }));

  // ---------- API ----------
  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(limiter(cfg.limits.api));
  api.use(cookieParser());
  api.use(express.json({ limit: '300kb' }));
  api.use(csrfGuard(cfg));
  api.use(sessions.attach);

  api.get('/config', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ siteName: cfg.siteName, turnstileSiteKey: cfg.turnstileSiteKey || null });
  });
  api.use('/auth', authRoutes({ db, cfg, sessions }));
  api.use('/publisher', publisherRoutes({ db, cfg }));
  api.use('/admin', adminRoutes({ db, cfg }));
  api.use('/', publicRoutes({ db, cfg }));
  api.use((req, res) => res.status(404).json({ error: 'Не найдено.' }));
  app.use('/api', api);

  seoRoutes({ app, db, cfg, publicDir });

  app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const isApi = req.path.startsWith('/api/');
    const send = (status, message, field) =>
      isApi ? res.status(status).json({ error: message, field }) : res.status(status).type('text/plain').send(message);
    if (err.type === 'entity.parse.failed') return send(400, 'Некорректные данные запроса.');
    if (err.type === 'entity.too.large') return send(413, 'Слишком большой запрос.');
    if (err instanceof HttpError) return send(err.status, err.message, err.field);
    console.error(`[error] ${req.method} ${req.path}:`, err);
    return send(500, 'Внутренняя ошибка сервера. Попробуйте позже.');
  });

  app.locals.sessions = sessions;
  return app;
}
