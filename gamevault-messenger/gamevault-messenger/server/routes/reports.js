import { Router } from 'express';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';

const REASONS = ['spam', 'abuse', 'fraud', 'illegal', 'other'];

/**
 * Жалобы. Содержимое переписки зашифровано, поэтому администратор его не видит:
 * цитату (excerpt) пользователь прикладывает сам и добровольно. Сервер не может проверить её подлинность —
 * это явно указано в админ-панели.
 */
export function reportRoutes(ctx) {
  const { db, cfg, audit } = ctx;
  const r = Router();
  r.use(requireAuth);

  r.post(
    '/reports',
    limiter(cfg.limits.report, 'Вы отправили слишком много жалоб. Попробуйте позже.'),
    ah(async (req, res) => {
      const b = req.body || {};
      const reportedId = v.int(b.userId, 'Пользователь', { min: 1, max: 2 ** 31 - 1, field: 'userId' });
      if (reportedId === req.user.id) throw bad('Нельзя пожаловаться на себя.');
      const target = await db.get('SELECT id FROM users WHERE id = ?', [reportedId]);
      if (!target) throw new HttpError(404, 'Пользователь не найден.');
      const reason = v.oneOf(b.reason, 'Причина', REASONS, { field: 'reason' });
      const details = v.text(b.details ?? '', 'Описание', { max: 1000, required: false, field: 'details' });
      const excerpt = v.text(b.excerpt ?? '', 'Цитата', { max: 1000, required: false, field: 'excerpt' });
      let convId = null;
      if (b.conversationId != null) {
        convId = v.int(b.conversationId, 'Чат', { min: 1, max: 2 ** 31 - 1, field: 'conversationId' });
        const m = await db.get('SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [convId, req.user.id]);
        if (!m) convId = null;
      }
      const dup = await db.get(
        `SELECT id FROM reports WHERE reporter_id = ? AND reported_id = ? AND status = 'open'`,
        [req.user.id, reportedId]
      );
      if (dup) throw new HttpError(409, 'Ваша жалоба на этого пользователя уже рассматривается.');
      await db.run(
        'INSERT INTO reports (reporter_id, reported_id, conversation_id, reason, details, excerpt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [req.user.id, reportedId, convId, reason, details || null, excerpt || null, nowIso()]
      );
      await audit({ actor: req.user.id, event: 'report_created', target: reportedId, ip: req.ip });
      res.status(201).json({ ok: true });
    })
  );

  return r;
}
