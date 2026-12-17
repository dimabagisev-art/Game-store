import { Router } from 'express';
import { HttpError, ah, bad, nowIso } from '../util.js';
import * as v from '../validators.js';
import { limiter } from '../security.js';
import { requireAuth } from '../auth.js';

export const REPORT_CATEGORIES = ['user', 'spam', 'abuse', 'fraud', 'group', 'appeal'];

/** Создаёт обращение (используется и для апелляций до входа). */
export async function createReport(db, { reporterId, reportedId = null, conversationId = null, category, details, excerpt = null, sanctionId = null }) {
  const now = nowIso();
  const row = await db.get(
    `INSERT INTO reports (reporter_id, reported_id, conversation_id, reason, category, details, excerpt, sanction_id, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?) RETURNING id`,
    [reporterId, reportedId, conversationId, category, category, details || null, excerpt || null, sanctionId, now, now]
  );
  await db.run('INSERT INTO report_events (report_id, actor_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?)', [row.id, reporterId, 'created', null, now]);
  return row.id;
}

/**
 * Жалобы и обращения. Содержимое переписки зашифровано, поэтому администрация его не видит:
 * цитату (excerpt) автор прикладывает сам и добровольно. Сервер не может проверить её подлинность —
 * это явно указано в админ-панели. Модераторы никогда не получают доступ к чатам.
 */
export function reportRoutes(ctx) {
  const { db, cfg, audit, sanctions, verify } = ctx;
  const r = Router();
  r.use(requireAuth);
  const lim = limiter(cfg.limits.report, 'Вы отправили слишком много жалоб. Попробуйте позже.');

  r.post('/reports', lim, ah(async (req, res) => {
    const b = req.body || {};
    const category = v.oneOf(b.category ?? b.reason, 'Категория', REPORT_CATEGORIES, { field: 'category' });
    const details = v.text(b.details ?? '', 'Описание', { max: 1000, required: category === 'appeal', min: category === 'appeal' ? 10 : 0, field: 'details' });
    const excerpt = v.text(b.excerpt ?? '', 'Цитата', { max: 1000, required: false, field: 'excerpt' });

    let reportedId = null;
    let convId = null;
    let sanctionId = null;
    if (category === 'appeal') {
      // Апелляция на собственное ограничение (мьют / спам-блок). Для бана есть вход-апелляция на экране входа.
      const act = await sanctions.active(req.user.id);
      const s = [act.mute, act.spam].find((x) => x && (!b.sanctionId || x.id === Number(b.sanctionId)));
      if (!s) throw bad('Нет действующего ограничения, которое можно обжаловать.');
      sanctionId = s.id;
    } else {
      if (b.userId != null) {
        reportedId = v.int(b.userId, 'Пользователь', { min: 1, max: 2 ** 31 - 1, field: 'userId' });
        if (reportedId === req.user.id) throw bad('Нельзя пожаловаться на себя.');
        if (!(await db.get('SELECT id FROM users WHERE id = ?', [reportedId]))) throw new HttpError(404, 'Пользователь не найден.');
      }
      if (b.conversationId != null) {
        convId = v.int(b.conversationId, 'Чат', { min: 1, max: 2 ** 31 - 1, field: 'conversationId' });
        const m = await db.get('SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [convId, req.user.id]);
        if (!m) convId = null;
      }
      if (category !== 'group' && reportedId == null) throw bad('Укажите пользователя.', 'userId');
      if (category === 'group' && convId == null) throw bad('Укажите группу, в которой вы состоите.', 'conversationId');
    }
    const dup = await db.get(
      `SELECT id FROM reports WHERE reporter_id = ? AND category = ? AND COALESCE(reported_id, 0) = ? AND COALESCE(conversation_id, 0) = ? AND status IN ('new', 'reviewing')`,
      [req.user.id, category, reportedId ?? 0, convId ?? 0]
    );
    if (dup) throw new HttpError(409, 'Ваше обращение уже рассматривается.');
    const id = await createReport(db, { reporterId: req.user.id, reportedId, conversationId: convId, category, details, excerpt, sanctionId });
    // жалобы на верифицированные аккаунты идут по закрытой схеме (владелец / администрация)
    const route = await verify.routeFor(reportedId);
    if (route) await db.run('UPDATE reports SET route = ? WHERE id = ?', [route, id]);
    await audit({ actor: req.user.id, event: 'report_created', target: id, ip: req.ip, meta: { category } });
    res.status(201).json({ ok: true, id });
  }));

  r.get('/reports/mine', ah(async (req, res) => {
    const rows = await db.all(
      `SELECT id, category, status, details, created_at, updated_at, resolution_note FROM reports WHERE reporter_id = ? ORDER BY id DESC LIMIT 50`, [req.user.id]
    );
    res.json({ items: rows.map((p) => ({ id: p.id, category: p.category, status: p.status, details: p.details, createdAt: p.created_at, updatedAt: p.updated_at, note: p.status === 'resolved' || p.status === 'dismissed' ? p.resolution_note : null })) });
  }));

  const mine = async (req) => {
    const id = parseInt(req.params.id, 10);
    const p = Number.isInteger(id) ? await db.get('SELECT * FROM reports WHERE id = ? AND reporter_id = ?', [id, req.user.id]) : null;
    if (!p) throw new HttpError(404, 'Обращение не найдено.');
    return p;
  };

  /** Переписка по обращению: видны только ответы сотрудников и свои материалы (внутренние заметки скрыты). */
  r.get('/reports/:id/thread', ah(async (req, res) => {
    const p = await mine(req);
    const ev = await db.all(
      `SELECT id, kind, note, created_at, actor_id FROM report_events WHERE report_id = ? AND kind IN ('reply', 'evidence_request', 'evidence', 'created') OR (report_id = ? AND kind LIKE 'status:%') ORDER BY id`,
      [p.id, p.id]
    );
    res.json({
      report: { id: p.id, category: p.category, status: p.status, details: p.details },
      events: ev.map((e) => ({ id: e.id, kind: e.kind, note: e.note, at: e.created_at, mine: e.actor_id === req.user.id })),
    });
  }));

  /** Автор добровольно дополняет обращение (например, по запросу доказательств). */
  r.post('/reports/:id/evidence', lim, ah(async (req, res) => {
    const p = await mine(req);
    if (p.status === 'resolved' || p.status === 'dismissed') throw new HttpError(409, 'Обращение уже закрыто.');
    const text = v.text(req.body?.text, 'Материалы', { min: 1, max: 1000, field: 'text' });
    await db.run('INSERT INTO report_events (report_id, actor_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?)', [p.id, req.user.id, 'evidence', text, nowIso()]);
    await db.run('UPDATE reports SET updated_at = ? WHERE id = ?', [nowIso(), p.id]);
    res.json({ ok: true });
  }));

  return r;
}
