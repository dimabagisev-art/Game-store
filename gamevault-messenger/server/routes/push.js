import { Router } from 'express';
import { ah, bad } from '../util.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';

/** /api/push — подписка браузера на уведомления о сообщениях (см. server/push.js). */
export function pushRoutes(ctx) {
  const { push, audit } = ctx;
  const r = Router();
  const lim = limiter({ windowMs: 10 * 60_000, limit: 60 }, 'Слишком много запросов. Подождите.', { perUser: true });
  r.use(requireAuth, lim);

  r.get('/key', ah(async (req, res) => res.json({ publicKey: await push.publicKey() })));

  r.get('/status', ah(async (req, res) => res.json(await push.status(req.user.id, req.query.endpoint))));

  r.post('/subscribe', ah(async (req, res) => {
    try {
      const out = await push.subscribe(req.user, req.sessionId, req.body || {}, req.get('user-agent'));
      await audit({ actor: req.user.id, event: 'push_subscribe', target: req.user.id, ip: req.ip, meta: { detail: out.detail } });
      res.status(201).json({ ok: true, ...out });
    } catch (e) {
      if (e.status === 400) throw bad(e.message);
      throw e;
    }
  }));

  r.post('/unsubscribe', ah(async (req, res) => {
    const removed = await push.unsubscribe(req.user.id, req.body?.endpoint);
    if (removed) await audit({ actor: req.user.id, event: 'push_unsubscribe', target: req.user.id, ip: req.ip });
    res.json({ ok: true, removed });
  }));
  return r;
}
