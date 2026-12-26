import { mountControl } from './control.js';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { ROOT } from './config.js';
import { HttpError } from './util.js';
import { csrfGuard, limiter } from './security.js';
import { createSessions } from './auth.js';
import { createMailer } from './mailer.js';
import { createAudit } from './audit.js';
import { createEventLog } from './eventlog.js';
import { createMonitor } from './monitor.js';
import { monitorRoutes } from './routes/monitor.js';
import { createHub } from './hub.js';
import { createRbac } from './rbac.js';
import { createCalls } from './calls.js';
import { createPush } from './push.js';
import { pushRoutes } from './routes/push.js';
import { createEconomy } from './economy.js';
import { economyRoutes } from './routes/economy.js';
import { createGvam } from './gvam.js';
import { createNft } from './nft.js';
import { createWalletSec } from './walletsec.js';
import { createUsernames } from './usernames.js';
import { createVerify } from './verify.js';
import { createSupport } from './support.js';
import { createImageGen } from './imagegen.js';
import { gvamRoutes, gvamAdminRoutes } from './routes/gvam.js';
import { socialRoutes, socialAdminRoutes, recoveryPublicRoutes } from './routes/social.js';
import { createSanctions } from './sanctions.js';
import { createSpam } from './spam.js';
import { getSettings } from './settings.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { conversationRoutes } from './routes/conversations.js';
import { reportRoutes } from './routes/reports.js';
import { adminRoutes } from './routes/admin.js';
import { newsRoutes } from './routes/news.js';
import { accountRoutes } from './routes/account.js';
import { createFairWorker } from './chess-fair-worker.js';
import { createMaintenance } from './maintenance.js';
import { gameRoutes, gameAdminRoutes } from './routes/games.js';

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
  const mailer = createMailer(cfg);
  const audit = createAudit(db);
  const events = createEventLog({ db, cfg });
  events.attachAudit(audit); // каждое действие из журнала аудита попадает и в журнал событий
  const hub = createHub({ db, cfg, sessions });
  hub.setLogger((e) => events.log(e));
  const rbac = createRbac(db);
  await rbac.ensureDefaults();
  const sanctions = createSanctions({ db, hub });
  const spam = createSpam({ db, sanctions, audit, limits: cfg.spam });
  const calls = createCalls({ db, hub, cfg, sanctions, events });
  const push = createPush({ db, cfg, events, hub, sender: cfg.pushSender });
  const monitor = createMonitor({ db, hub, calls, events, cfg });
  hub.onCloseHook(() => monitor.stop());
  const economy = createEconomy({ db, hub, audit, sanctions });
  await economy.seedCatalog();
  const gvam = createGvam({ db, hub, audit });
  const nft = createNft({ db, hub, audit, gvam });
  const usernames = createUsernames({ db, hub, audit, gvam, sessions });
  const verify = createVerify({ db, hub, audit, rbac });
  const support = createSupport({ db, hub, audit });
  const walletsec = createWalletSec({ db, cfg, hub, audit, gvam, nft, economy, market2: usernames });
  const ctx = { db, cfg, events, push, monitor, mailer, sessions, audit, hub, rbac, sanctions, spam, calls, economy, gvam, nft, usernames, verify, support, walletsec };
  ctx.fair = createFairWorker(db,undefined,hub);
  ctx.imagegen = createImageGen({ db, saveImage: (...a) => ctx.studioSaveImage(...a) });
  await gvam.market();

  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxy(cfg.trustProxy));
  hub.setClientIp(req=>Object.getOwnPropertyDescriptor(express.request,'ip').get.call({
    app,headers:req.headers,connection:req.socket,socket:req.socket
  }));

  const turnstile = cfg.turnstileSiteKey ? ['https://challenges.cloudflare.com'] : [];
  // WebSocket на тот же хост; явные ws:/wss: нужны старым Safari, где 'self' не покрывает WebSocket
  const wsSrc = cfg.isProd ? ['wss:'] : ['ws:', 'wss:'];
  app.use(compression());
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'", ...turnstile],
          'style-src': ["'self'"],
          'img-src': ["'self'", 'data:', 'blob:'],
          'media-src': ["'self'", 'blob:'],
          'font-src': ["'self'"],
          'connect-src': ["'self'", ...wsSrc, ...turnstile],
          'frame-src': turnstile.length ? turnstile : ["'none'"],
          'object-src': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
          ...(cfg.isProd ? { 'upgrade-insecure-requests': [] } : {}),
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginEmbedderPolicy: false,
      // Камера и микрофон нужны только нашему сайту (звонки)
      permissionsPolicy: undefined,
      hsts: cfg.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    })
  );
  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()');
    next();
  });

  app.get('/healthz', async (req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  await mountControl(app,ctx,publicDir);
  app.use(
    express.static(publicDir, {
      index: false,
      setHeaders: (res, file) => {
        res.setHeader('Cache-Control', /\.(svg|png|ico|jpg|webp|woff2?)$/.test(file) ? 'public, max-age=86400' : 'no-cache');
      },
    })
  );

  // ---------- API ----------
  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(monitor.apiStats);
  api.use(limiter(cfg.limits.api));
  api.use(cookieParser());
  // Сообщения содержат конверты для каждого участника — им нужен больший лимит JSON
  api.use('/conversations/:id/messages', express.json({ limit: '6mb' }));
  api.use(express.json({ limit: '300kb' }));
  api.use(csrfGuard(cfg));
  api.use(sessions.attach);

  api.get('/config', async (req, res) => {
    const s = await getSettings(db);
    const ice = [];
    if (cfg.ice.stun.length) ice.push({ urls: cfg.ice.stun });
    if (cfg.ice.turnUrls.length && cfg.ice.turnUsername) {
      ice.push({ urls: cfg.ice.turnUrls, username: cfg.ice.turnUsername, credential: cfg.ice.turnCredential });
    }
    res.json({
      siteName: cfg.siteName,
      phoneRequired:!!cfg.phoneRequired,
      retentionDays: cfg.retentionDays,
      messageRetentionDays: cfg.messageRetentionDays,
      contactEmail: s.contact_email || cfg.contactEmail || null,
      operatorName: s.operator_name || cfg.operatorName || null,
      turnstileSiteKey: cfg.turnstileSiteKey || null,
      mailEnabled: cfg.mailEnabled,
      requireEmailVerification: cfg.requireEmailVerification,
      registrationEnabled: s.registration_enabled === '1',
      announcement: s.announcement,
      maxUploadBytes: cfg.maxUploadMb * 1024 * 1024,
      iceServers: ice,
      hasTurn: cfg.ice.turnUrls.length > 0,
    });
  });
  api.use('/auth', recoveryPublicRoutes(ctx));
  api.use('/auth', authRoutes(ctx));
  api.use('/admin', monitorRoutes(ctx));
  api.use('/admin/games', gameAdminRoutes(ctx));
  api.use('/games', gameRoutes(ctx));
  api.use('/push', pushRoutes(ctx));
  api.use('/admin', adminRoutes(ctx));
  api.use('/admin', gvamAdminRoutes(ctx));
  api.use('/admin', socialAdminRoutes(ctx));
  api.use('/', userRoutes(ctx));
  api.use('/', conversationRoutes(ctx));
  api.use('/', reportRoutes(ctx));
  api.use('/', newsRoutes(ctx));
  api.use('/', accountRoutes(ctx));
  api.use('/', economyRoutes(ctx));
  api.use('/', gvamRoutes(ctx));
  api.use('/', socialRoutes(ctx));
  api.use((req, res) => res.status(404).json({ error: 'Не найдено.' }));
  app.use('/api', api);

  // Одностраничное приложение: любой не-API GET отдаёт index.html (ссылки из писем и т.п.)
  const indexFile = path.join(publicDir, 'index.html');
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/ws' || path.extname(req.path)) return next();
    if (!fs.existsSync(indexFile)) return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });
  app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const isApi = req.path.startsWith('/api/') || req.path.startsWith('/control/');
    const send = (status, message, extra = {}) =>
      isApi ? res.status(status).json({ error: message, ...extra }) : res.status(status).type('text/plain').send(message);
    if (err.type === 'entity.parse.failed') return send(400, 'Некорректные данные запроса.');
    if (err.type === 'entity.too.large') return send(413, 'Слишком большой запрос.');
    if (err instanceof HttpError) {
      // попытки несанкционированного доступа: 403 в любом месте API и 401 в админке (401 в остальных местах — обычное «не вошёл»)
      if (isApi && (err.status === 403 || (err.status === 401 && req.path.startsWith('/api/admin')))) {
        events.fromReq(req, { type: 'unauthorized', level: 'warning', result: 'denied', code: String(err.status), summary: `${req.method} ${req.path.replace(/\/\d+/g, '/:id').slice(0, 80)}` });
      }
      return send(err.status, err.message, { field: err.field, code: err.code, ...(err.extra || {}) });
    }
    console.error(`[error] ${req.method} ${req.path}:`, err);
    const dbErr = /^(SQLITE|[0-9A-Z]{5}$)/.test(String(err?.code || '')) || /database|connection|ECONNRESET|ETIMEDOUT|sqlite|postgres/i.test(String(err?.message || ''));
    events.fromReq(req, { type: dbErr ? 'db_error' : 'api_error', level: 'error', result: 'error', code: String(err?.code || err?.name || 'ERR').slice(0, 40), summary: `${req.method} ${req.path.replace(/\/\d+/g, '/:id').slice(0, 80)}: ${String(err?.message || '').slice(0, 120)}` });
    return send(500, 'Внутренняя ошибка сервера. Попробуйте позже.');
  });

  const maintenance = createMaintenance(ctx);
  app.locals.maintenance = maintenance;
  app.locals.audit = audit;
  app.locals.sessions = sessions;
  app.locals.hub = hub;
  app.locals.mailer = mailer;
  app.locals.ctx = ctx;
  return app;
}
