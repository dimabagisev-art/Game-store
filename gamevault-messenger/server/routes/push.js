import { Router } from 'express';
import { HttpError, ah } from '../util.js';
import { requireAuth } from '../auth.js';
import { validEndpoint, validKeys } from '../push.js';

/** Подписка браузера на фоновые уведомления. Все маршруты — только для вошедшего пользователя. */
export default function pushRoutes(ctx) {
  const r = Router();
  const { push } = ctx;

  r.get('/push/key', requireAuth, ah(async (req, res) => res.json({ publicKey: await push.publicKey() })));

  r.post('/push/subscribe', requireAuth, ah(async (req, res) => {
    const b = req.body || {};
    if (!validEndpoint(b.endpoint) || !validKeys(b.keys)) throw new HttpError(400, 'Некорректная подписка.');
    await push.subscribe(req.user.id, req.sessionId, { endpoint: b.endpoint, keys: b.keys }, req.get('user-agent'));
    res.json({ ok: true });
  }));

  r.post('/push/unsubscribe', requireAuth, ah(async (req, res) => {
    const e = req.body?.endpoint;
    if (typeof e !== 'string' || e.length > 700) throw new HttpError(400, 'Некорректная подписка.');
    await push.unsubscribe(req.user.id, e);
    res.json({ ok: true });
  }));
  return r;
}
