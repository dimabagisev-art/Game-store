import { HttpError, nowIso } from './util.js';
import { isStaff } from './rbac.js';

/**
 * Антиспам. Работает ТОЛЬКО по метаданным: сервер не видит текст (E2EE).
 * Клиент присылает «отпечаток» сообщения fp (хеш нормализованного текста с солью «отправитель + день» —
 * по нему нельзя восстановить текст или сопоставить сообщения разных людей) и флаг lk (есть ссылка).
 * Клиент, который их не присылает, всё равно ограничен счётчиками частоты и новых контактов.
 *
 * Принципы против ложных срабатываний:
 *  - обычная переписка (даже быстрая, одинаковые «ок»/«+» в одном чате) не наказывается;
 *  - автоматическое наказание — только за признаки рассылки: одно и то же в МНОГИХ разных чатах, лавина новых личных
 *    чатов, массовые приглашения, ссылки от нового аккаунта во много чатов;
 *  - первое автонаказание короткое (15 минут) и обжалуется; сотрудники из детектора исключены;
 *  - всё, что не достигло порога наказания, лишь мягко притормаживается (429) без санкций.
 */
export const SPAM_LIMITS = {
  windowMs: 10 * 60_000,
  fanoutNew: 6, fanout: 14, repeatInChat: 6,
  burstPerMin: 90,            // сообщений в минуту со всех чатов — выше только притормаживаем
  sameFpChats: 5,             // одинаковый отпечаток в стольких разных чатах…
  sameFpCount: 8,             // …и столько раз за окно — рассылка
  newDmSoft: 10, newDmHard: 20, newDmSoftNew: 5, newDmHardNew: 10,       // новые личные чаты за окно (обычн. / новый аккаунт)
  inviteSoft: 40, inviteHard: 80, inviteSoftNew: 10, inviteHardNew: 25,  // приглашённые в группы за окно
  linkChatsNew: 3,            // новый аккаунт: ссылки в стольких разных чатах — подозрительно
  spamBlockGapMs: 5_000,      // медленный режим для пользователя со спам-блоком
  newAccountMs: 24 * 3600_000,
};

const FP_RE = /^[A-Za-z0-9_-]{8,40}$/;

export function createSpam({ db, sanctions, audit, limits = {} }) {
  const L = { ...SPAM_LIMITS, ...limits };
  const since = (ms) => new Date(Date.now() - ms).toISOString();
  const isNew = (u) => Date.now() - Date.parse(u.created_at) < L.newAccountMs;
  const exempt = (u) => isStaff(u.role);

  const event = (userId, kind, { fp = null, ref = null } = {}) =>
    db.run('INSERT INTO spam_events (user_id, kind, fp, ref, created_at) VALUES (?, ?, ?, ?, ?)', [userId, kind, fp, ref, nowIso()]);

  const count = async (userId, kind, ms) =>
    Number((await db.get('SELECT COUNT(*) AS n FROM spam_events WHERE user_id = ? AND kind = ? AND created_at > ?', [userId, kind, since(ms)])).n);

  /** Автоматическое спам-блокирование с эскалацией: 15 мин → 1 ч → 24 ч (по числу автонаказаний за 7 дней). */
  async function autoBlock(user, reason, code) {
    // привилегия верификации: иммунитет к АВТОМАТИЧЕСКОЙ спам-блокировке (владелец может отключить в настройках; ручные наказания не затрагиваются)
    const vf = await db.get('SELECT 1 AS x FROM verifications WHERE user_id = ?', [user.id]);
    if (vf) {
      const st = await db.get(`SELECT value FROM economy_settings WHERE key = 'verify_spam_immunity'`);
      if (!st || st.value !== '0') { await audit({ actor: null, event: 'spam_auto_block_skipped_verified', target: user.id, meta: { code } }); return; }
    }
    const existing=(await sanctions.active(user.id)).spam;
    if(existing) throw slow('Дождитесь окончания ограничения.');
    const prev = Number((await db.get(
      `SELECT COUNT(*) AS n FROM sanctions WHERE user_id = ? AND kind = 'spam' AND source = 'auto' AND created_at > ?`, [user.id, since(7 * 86400_000)]
    )).n);
    const ms = [15 * 60_000, 3600_000, 24 * 3600_000][Math.min(prev, 2)];
    const out = await sanctions.issue({ userId: user.id, kind: 'spam', reason, duration: null, ms, by: null, source: 'auto' });
    await audit({ actor: null, event: 'spam_auto_block', target: user.id, meta: { code }, reason, next: { expiresAt: out.expiresAt } });
    throw new HttpError(403, 'Включена спам-защита: ' + reason, undefined, 'spam_blocked', { restriction: { kind: 'spam', reason, expiresAt: out.expiresAt } });
  }

  const slow = (text) => new HttpError(429, text, undefined, 'slow_down');

  /** Проверка перед отправкой сообщения (kind 'm'). Бросает HttpError, если отправлять нельзя. */
  // Requests for one sender are checked in order, including scheduled deliveries.
  const pending=new Map();
  async function checkMessage(user, data){
    const tail=pending.get(user.id)||Promise.resolve();
    const job=tail.catch(()=>{}).then(()=>inspectMessage(user,data));
    pending.set(user.id,job);
    try {return await job;} finally {if(pending.get(user.id)===job) pending.delete(user.id);}
  }
  async function inspectMessage(user, { convId, fp, lk, convKind }) {
    if (user.mute) {
      throw new HttpError(403, 'Вам временно запрещено отправлять сообщения.', undefined, 'muted',
        { restriction: { kind: 'mute', reason: user.mute.reason, expiresAt: user.mute.expires_at } });
    }
    const cleanFp = typeof fp === 'string' && FP_RE.test(fp) ? fp : null;
    const link = lk === true || lk === 1;
    if (user.spamBlock) {
      const sb = { kind: 'spam', reason: user.spamBlock.reason, expiresAt: user.spamBlock.expires_at };
      if (link) throw new HttpError(403, 'Под спам-блокировкой нельзя отправлять ссылки.', undefined, 'spam_blocked', { restriction: sb });
      const last = await db.get(`SELECT created_at FROM spam_events WHERE user_id = ? AND kind = 'msg' ORDER BY id DESC LIMIT 1`, [user.id]);
      if (last && Date.now() - Date.parse(last.created_at) < L.spamBlockGapMs) {
        throw new HttpError(429, 'Спам-блокировка: сообщения можно отправлять не чаще раза в 5 секунд.', undefined, 'spam_blocked', { restriction: sb });
      }
    }
    if (!exempt(user)) {
      if ((await count(user.id, 'msg', 60_000)) >= L.burstPerMin) throw slow('Слишком много сообщений подряд. Подождите немного.');
      if(convKind==='dm'){
        const chats=await db.all("SELECT DISTINCT ref FROM spam_events WHERE kind='out_dm' AND user_id=? AND created_at>?",[user.id,since(60000)]);
        const many=new Set([...chats.map(r=>r.ref),convId]).size;
        if(many>=(isNew(user)?L.fanoutNew:L.fanout)){
          const attempts=await count(user.id,'fanout_limit',L.windowMs);
          await event(user.id,'fanout_limit',{ref:convId});
          if(attempts>=2) await autoBlock(user,'массовая рассылка по личным чатам','dm_fanout');
          throw slow('Слишком много разных чатов за минуту. Попробуйте позже.');
        }
      }
      if (cleanFp) {
        const rows = await db.all(
          `SELECT ref, COUNT(*) AS n FROM spam_events WHERE user_id = ? AND kind = 'msg' AND fp = ? AND created_at > ? GROUP BY ref`,
          [user.id, cleanFp, since(L.windowMs)]
        );
        if((convKind==='group'||link) && Number(rows.find(r=>r.ref===convId)?.n)>=L.repeatInChat){
          const burst=await db.get("SELECT COUNT(*) AS n FROM spam_events WHERE kind='msg' AND user_id=? AND ref=? AND fp=? AND created_at>?",
            [user.id,convId,cleanFp,since(15000)]);
          if(Number(burst.n)>=L.repeatInChat) throw slow('Слишком много повторов. Подождите 15 секунд.');
        }
        const total = rows.reduce((a, r) => a + Number(r.n), 0);
        const chats = new Set(rows.map((r) => r.ref).concat([convId])).size;
        if (chats >= L.sameFpChats && total + 1 >= L.sameFpCount) {
          await autoBlock(user, 'массовая отправка одинаковых сообщений в разные чаты', 'same_fp');
        }
      }
      if (link && isNew(user) && convKind !== 'saved') {
        const rows = await db.all(`SELECT DISTINCT ref FROM spam_events WHERE user_id = ? AND kind = 'link' AND created_at > ?`, [user.id, since(L.windowMs)]);
        const chats = new Set(rows.map((r) => r.ref).concat([convId])).size;
        if (chats >= L.linkChatsNew) await autoBlock(user, 'подозрительная рассылка ссылок с нового аккаунта', 'new_links');
      }
    }
    if(convKind==='dm' && !exempt(user)) await event(user.id,'out_dm',{ref:convId});
    await event(user.id, 'msg', { fp: cleanFp, ref: convId });
    if (link && convKind !== 'saved') await event(user.id, 'link', { ref: convId });
  }

  /** Создание нового личного чата. */
  async function checkNewDm(user) {
    if (user.mute) throw new HttpError(403, 'Вам временно запрещено писать новым людям.', undefined, 'muted', { restriction: { kind: 'mute', reason: user.mute.reason, expiresAt: user.mute.expires_at } });
    if (user.spamBlock) {
      throw new HttpError(403, 'Под спам-блокировкой нельзя начинать новые чаты.', undefined, 'spam_blocked',
        { restriction: { kind: 'spam', reason: user.spamBlock.reason, expiresAt: user.spamBlock.expires_at } });
    }
    if (exempt(user)) return;
    const n = await count(user.id, 'dm_new', L.windowMs);
    const nw = isNew(user);
    if (n >= (nw ? L.newDmHardNew : L.newDmHard)) await autoBlock(user, 'массовое создание новых чатов', 'mass_dm');
    if (n >= (nw ? L.newDmSoftNew : L.newDmSoft)) {
      await event(user.id, 'dm_new'); // настойчивые попытки продолжают копиться и доходят до жёсткого порога
      throw slow(nw ? 'Новые аккаунты могут начинать ограниченное число чатов в час. Попробуйте позже.' : 'Слишком много новых чатов подряд. Попробуйте позже.');
    }
  }
  const recordNewDm = (user) => event(user.id, 'dm_new');

  /** Приглашение count человек в группы (создание группы или добавление участников). */
  async function checkInvites(user, cnt) {
    if (user.mute) throw new HttpError(403, 'Вам временно запрещено приглашать людей.', undefined, 'muted', { restriction: { kind: 'mute', reason: user.mute.reason, expiresAt: user.mute.expires_at } });
    if (user.spamBlock) {
      throw new HttpError(403, 'Под спам-блокировкой нельзя приглашать людей в группы.', undefined, 'spam_blocked',
        { restriction: { kind: 'spam', reason: user.spamBlock.reason, expiresAt: user.spamBlock.expires_at } });
    }
    if (exempt(user)) return;
    const used = Number((await db.get(`SELECT COALESCE(SUM(ref), 0) AS n FROM spam_events WHERE user_id = ? AND kind = 'invite' AND created_at > ?`, [user.id, since(L.windowMs)])).n);
    const nw = isNew(user);
    if (used + cnt > (nw ? L.inviteHardNew : L.inviteHard)) await autoBlock(user, 'массовые приглашения в группы', 'mass_invite');
    if (used + cnt > (nw ? L.inviteSoftNew : L.inviteSoft)) {
      await event(user.id, 'invite', { ref: cnt });
      throw slow('Слишком много приглашений за короткое время. Попробуйте позже.');
    }
  }
  const recordInvites = (user, cnt) => event(user.id, 'invite', { ref: cnt });

  async function cleanup() {
    await db.run('DELETE FROM spam_events WHERE created_at < ?', [since(24 * 3600_000)]);
  }

  return { checkMessage, checkNewDm, recordNewDm, checkInvites, recordInvites, cleanup, limits: L };
}
