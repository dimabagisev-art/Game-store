import { HttpError, nowIso } from './util.js';
import { checkEnvelopes, storeMessage } from './messages.js';
import { memberIds } from './chat.js';
import { assertCanMessage } from './users.js';
import { notifyDueNews } from './routes/news.js';

/**
 * Фоновые задачи (раз в ~30 секунд, один экземпляр сервера):
 *  - публикация запланированных новостей и рассылка важных объявлений;
 *  - отправка отложенных сообщений;
 *  - срабатывание напоминаний;
 *  - автоудаление сообщений во временных чатах;
 *  - уведомление об окончании временных ограничений (сами ограничения истекают по времени без этой задачи);
 *  - очистка служебных данных антиспама.
 * Каждая задача изолирована: сбой одной не останавливает остальные.
 */
import { IP_REMOVED } from './audit.js';
import { expireGames } from './games.js';

import { locked } from './control.js';
export function createMaintenance(ctx) {
  const { db, hub, sanctions, spam, cfg, audit } = ctx;
  let timer = null;
  let last = Date.now();
  let lastCleanup = 0;
  let lastAlerts = 0;
  let running = false;

  const safe = async (name, fn) => {
    try { if(ctx.suspended) return 0; return await fn(); } catch (e) { console.error(`[maintenance] ${name}:`, e.message); return 0; }
  };

  async function releaseScheduled() {
    const due = await db.all(`SELECT * FROM scheduled_messages WHERE status = 'pending' AND send_at <= ? ORDER BY send_at LIMIT 50`, [nowIso()]);
    let sent = 0;
    for (const s of due) {
      const { changes } = await db.run(`UPDATE scheduled_messages SET status = 'sending' WHERE id = ? AND status = 'pending'`, [s.id]);
      if (!changes) continue;
      const fail = async (code) => {
        await db.run(`UPDATE scheduled_messages SET status = 'failed', error = ? WHERE id = ?`, [code, s.id]);
        await sanctions.notice(s.user_id, 'scheduled_failed', { id: s.id, conversationId: s.conversation_id, code });
      };
      try {
        const user = await db.get(`SELECT id,status,role,created_at FROM users WHERE id = ?`, [s.user_id]);
        const conv = await db.get('SELECT id, kind, perm_send FROM conversations WHERE id = ?', [s.conversation_id]);
        const member = conv && (await db.get('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [conv.id, s.user_id]));
        if (!user || user.status !== 'active' || !conv || !member) { await fail('not_member'); continue; }
        const act = await sanctions.active(s.user_id);
        if (act.ban || act.mute || act.spam) { await fail('restricted'); continue; }
        if (conv.kind === 'group' && conv.perm_send === 'admins' && member.role !== 'owner' && member.role !== 'admin') { await fail('forbidden'); continue; }
        const members = await memberIds(db, conv.id);
        if (conv.kind === 'dm') {
          const peer = members.find((id) => id !== s.user_id);
          if (peer) await assertCanMessage(db, s.user_id, peer);
        }
        const stored = JSON.parse(s.envelopes);
        const envelopes = Object.fromEntries(Object.entries(stored).map(([k, t]) => [k, JSON.parse(t)]));
        const { prepared, senderKeyId } = await checkEnvelopes(db, { id: s.user_id }, envelopes, members);
        try { await spam.checkMessage(user,{convId:conv.id,convKind:conv.kind}); }
        catch(e){ if([403,429].includes(e.status)){await fail('restricted');continue;} throw e; }
        await storeMessage(ctx, { convId: conv.id, senderId: s.user_id, mid: s.client_mid, kind: 'm', prepared, senderKeyId, members });
        await db.run(`UPDATE scheduled_messages SET status = 'sent', sent_at = ?, envelopes = '{}' WHERE id = ?`, [nowIso(), s.id]);
        hub.emit([s.user_id], { t: 'scheduled', id: s.id });
        sent++;
      } catch (e) {
        await fail(e instanceof HttpError ? e.code || 'rejected' : 'error');
        if (!(e instanceof HttpError)) console.error('[maintenance] отложенное сообщение:', e.message);
      }
    }
    // успешно отправленные и старые неудачные записи не копим
    await db.run(`DELETE FROM scheduled_messages WHERE status IN ('sent', 'failed') AND created_at < ?`, [new Date(Date.now() - 7 * 86400_000).toISOString()]);
    return sent;
  }

  async function fireReminders() {
    const due = await db.all(
      `SELECT r.id, r.user_id, r.conversation_id, r.message_id, g.seq FROM reminders r JOIN messages g ON g.id = r.message_id
        WHERE r.fired_at IS NULL AND r.remind_at <= ? LIMIT 200`, [nowIso()]
    );
    for (const r of due) {
      const { changes } = await db.run('UPDATE reminders SET fired_at = ? WHERE id = ? AND fired_at IS NULL', [nowIso(), r.id]);
      if (!changes) continue;
      await sanctions.notice(r.user_id, 'reminder', { id: r.id, conversationId: r.conversation_id, messageId: r.message_id, seq: r.seq });
      hub.emit([r.user_id], { t: 'reminder', id: r.id, convId: r.conversation_id, messageId: r.message_id });
    }
    await db.run('DELETE FROM reminders WHERE fired_at IS NOT NULL AND fired_at < ?', [new Date(Date.now() - 30 * 86400_000).toISOString()]);
    return due.length;
  }

  async function purgeTtl() {
    const convs = await db.all('SELECT id, ttl_seconds FROM conversations WHERE ttl_seconds IS NOT NULL');
    let total = 0;
    for (const c of convs) {
      const cutoff = new Date(Date.now() - c.ttl_seconds * 1000).toISOString();
      const old = await db.get('SELECT MAX(seq) AS s, COUNT(*) AS n FROM messages WHERE conversation_id = ? AND created_at < ?', [c.id, cutoff]);
      if (Number(old.n) > 0) {
        await db.run('DELETE FROM messages WHERE conversation_id = ? AND created_at < ?', [c.id, cutoff]); // конверты, закрепы и напоминания удаляются каскадом
        await db.run('DELETE FROM blobs WHERE conversation_id = ? AND created_at < ?', [c.id, cutoff]);
        hub.emit(await memberIds(db, c.id), { t: 'purged', convId: c.id, upToSeq: Number(old.s) });
        total += Number(old.n);
      }
    }
    return total;
  }

  /**
   * Автоочистка по сроку хранения (раз в час):
   *  — IP-адреса и user-agent в сеансах и IP в журнале действий старше retentionDays (90) заменяются пометкой «IP удалён» (сами записи журнала остаются);
   *  — сеансы, не использовавшиеся дольше срока, известные устройства, антиспам-метки и токены писем удаляются;
   *  — зашифрованные сообщения и файлы старше messageRetentionDays (90; 0 — выключено) удаляются вместе с конвертами, закрепами и напоминаниями.
   */
  async function purgeRetention() {
    const days = cfg?.retentionDays || 90;
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    let n = 0;
    await db.run('DELETE FROM access_rules WHERE until_at<=? OR sanction_id IN (SELECT id FROM sanctions WHERE revoked_at IS NOT NULL)',[nowIso()]);
    await db.run('DELETE FROM access_exceptions WHERE NOT EXISTS (SELECT 1 FROM access_rules WHERE access_rules.sanction_id=access_exceptions.sanction_id)');
    n += (await db.run('DELETE FROM sessions WHERE last_used_at < ?', [cutoff])).changes || 0;
    n += (await db.run(`UPDATE sessions SET ip = ?, user_agent = NULL WHERE created_at < ? AND ip IS NOT NULL AND ip != ?`, [IP_REMOVED, cutoff, IP_REMOVED])).changes || 0;
    n += (await db.run('DELETE FROM known_devices WHERE last_seen_at < ?', [cutoff])).changes || 0;
    n += (await db.run('DELETE FROM spam_events WHERE created_at < ?', [cutoff])).changes || 0;
    n += (await db.run('DELETE FROM email_tokens WHERE created_at < ?', [cutoff])).changes || 0;
    if (audit?.redactIps) {
      const k = await audit.redactIps(cutoff);
      n += k;
      if (k) await audit({ event: 'ip_redaction', meta: { records: k, olderThanDays: days } });
    }
    if (ctx.events?.redactIps) {
      const k = await ctx.events.redactIps(cutoff);
      n += k;
      if (k) await audit({ event: 'ip_redaction_events', meta: { records: k, olderThanDays: days } });
    }
    await purgeOldMessages();
    return n;
  }

  async function purgeOldMessages() {
    const md = cfg?.messageRetentionDays ?? 90;
    if (!md) return 0;
    const cutoff = new Date(Date.now() - md * 86400_000).toISOString();
    const convs = await db.all('SELECT conversation_id AS id, MAX(seq) AS s, COUNT(*) AS n FROM messages WHERE created_at < ? GROUP BY conversation_id', [cutoff]);
    let total = 0;
    for (const c of convs) {
      await db.run('DELETE FROM messages WHERE conversation_id = ? AND created_at < ?', [c.id, cutoff]); // конверты, закрепы и напоминания удаляются каскадом
      await db.run('DELETE FROM blobs WHERE conversation_id = ? AND created_at < ?', [c.id, cutoff]);
      hub.emit(await memberIds(db, c.id), { t: 'purged', convId: c.id, upToSeq: Number(c.s) });
      total += Number(c.n);
    }
    await db.run('DELETE FROM blobs WHERE created_at < ?', [cutoff]);
    return total;
  }

  async function sanctionExpiry() {
    const now = nowIso();
    const from = new Date(last - 60_000).toISOString();
    const rows = await db.all(
      `SELECT id, user_id, kind FROM sanctions WHERE kind != 'warn' AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ? AND expires_at > ?`, [now, from]
    );
    for (const s of rows) {
      await sanctions.notice(s.user_id, 'sanction_expired', { id: s.id, kind: s.kind });
      hub.emit([s.user_id], { t: 'refresh' });
    }
    return rows.length;
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      ctx.suspended=await locked(db);
      if(ctx.suspended) return;
      await safe('news', () => notifyDueNews(ctx));
      await safe('scheduled', releaseScheduled);
      await safe('reminders', fireReminders);
      await safe('ttl', purgeTtl);
      await safe('sanctions', sanctionExpiry);
      await safe('games', () => expireGames(ctx));
      await safe('gvam_rate', () => ctx.gvam?.tick());
      await safe('db_ping', () => ctx.monitor?.pingDb());
      if (Date.now() - lastAlerts > 60_000) { lastAlerts = Date.now(); await safe('alerts', () => ctx.monitor?.evaluate()); }
      if (Date.now() - lastCleanup > 3600_000) {
        lastCleanup = Date.now();
        await safe('spam', () => spam.cleanup());
        await safe('retention', purgeRetention);
        await safe('eventlog_prune', () => ctx.events?.prune());
        await safe('games_purge', () => db.run(
          "DELETE FROM chess_games WHERE state = 'finished' AND updated_at < ? AND NOT EXISTS (SELECT 1 FROM chess_cases WHERE game_id = chess_games.id AND restricted_until > ?)",
          [new Date(Date.now() - 30 * 86400_000).toISOString(), nowIso()]
        ));
        await safe('support_purge', () => ctx.support?.purge(cfg?.retentionDays || 90));
      }
    } finally {
      last = Date.now();
      running = false;
    }
  }

  const start = (ms = 30_000) => { timer = setInterval(tick, ms); timer.unref?.(); };
  const stop = () => clearInterval(timer);
  return { tick, start, stop, evaluateAlerts: () => ctx.monitor?.evaluate(), releaseScheduled, fireReminders, purgeTtl, purgeRetention, purgeOldMessages };
}
