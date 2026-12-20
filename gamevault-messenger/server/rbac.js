import { HttpError } from './util.js';

/**
 * Роли и права. Все проверки выполняются на сервере.
 * Ранги: нельзя действовать на пользователя того же или более высокого ранга, нельзя менять собственную роль.
 * Владелец (owner) всегда имеет все права — его набор не редактируется и не хранится в БД.
 */
export const ROLES = ['owner', 'administrator', 'moderator', 'support', 'observer', 'user'];
export const STAFF_ROLES = ['owner', 'administrator', 'moderator', 'support', 'observer'];
export const RANK = { owner: 100, administrator: 80, moderator: 50, support: 30, observer: 10, user: 0 };
export const EDITABLE_ROLES = ['administrator', 'moderator', 'support', 'observer'];

export const PERMS = [
  'stats.view',
  'users.view',          // профиль, статус, история наказаний
  'users.view_private',  // e-mail и IP (чувствительные данные) — модераторам не выдаётся
  'users.block',         // блокировка / разблокировка аккаунта
  'users.mute',          // временный запрет отправки сообщений
  'users.warn',
  'users.spamblock',
  'users.sanction_revoke',
  'users.sessions_kill',
  'sanctions.permanent', // бессрочные наказания
  'roles.assign',        // назначение ролей (только владелец по умолчанию)
  'reports.view',
  'reports.handle',      // менять статус, выносить решения
  'reports.assign',
  'reports.reply',       // отвечать пользователю, запрашивать доказательства
  'appeals.handle',      // решать апелляции
  'news.manage',
  'audit.view',
  'settings.manage',
  'gifts.manage',        // каталог подарков, выдача подарков
  'economy.view',        // кошельки, транзакции, статистика, подозрительные операции
  'economy.adjust',      // начисление и списание GVC (с обязательной причиной)
  'economy.settings',    // настройки экономики (по умолчанию только владелец)
  'nft.manage',          // Gift Studio: NFT-коллекции, изображения, подарки, объявления
  'gvam.view',           // просмотр рынка GVAM, транзакций, подозрительных операций
  'gvam.manage',         // курс, модель рынка, комиссии, пауза операций (по умолчанию только владелец)
  'gvam.adjust',         // корректировка баланса GVAM с обязательной причиной (по умолчанию только владелец)
  'verify.grant',        // выдача верификации «от команды администрации» и «сообщества»
  'verify.review',       // рассмотрение заявок на верификацию из бота @Verification (по умолчанию только владелец)
  'support.reply',       // ответы в чате поддержки
  'logs.view',           // журнал системных событий (без IP — IP только с users.view_private)
  'logs.export',         // экспорт журнала в CSV/JSON (требует повторного ввода пароля)
  'monitor.view',        // мониторинг звонков и системы
  'alerts.view',         // оповещения
  'alerts.manage',       // отметить оповещение как обработанное
  'games.view',
  'games.moderate',
];

/** Роль «Наблюдатель» только читает: ей можно выдавать лишь права из этого списка (проверяется на сервере). */
export const OBSERVER_ALLOWED = ['stats.view', 'users.view', 'reports.view', 'audit.view', 'logs.view', 'monitor.view', 'alerts.view', 'economy.view', 'gvam.view', 'games.view'];

export const DEFAULT_PERMS = {
  administrator: [
    'games.view', 'games.moderate',
    'stats.view', 'users.view', 'users.view_private', 'users.block', 'users.mute', 'users.warn', 'users.spamblock',
    'users.sanction_revoke', 'users.sessions_kill', 'sanctions.permanent',
    'reports.view', 'reports.handle', 'reports.assign', 'reports.reply', 'appeals.handle', 'news.manage',
    'gifts.manage', 'economy.view', 'economy.adjust', 'nft.manage', 'gvam.view', 'verify.grant', 'support.reply',
    'logs.view', 'logs.export', 'monitor.view', 'alerts.view', 'alerts.manage',
  ],
  moderator: [
    'games.view', 'games.moderate',
    'stats.view', 'users.view', 'users.mute', 'users.warn', 'users.spamblock',
    'reports.view', 'reports.handle', 'reports.reply', 'support.reply', 'alerts.view',
  ],
  support: ['users.view', 'reports.view', 'reports.reply', 'support.reply'],
  observer: ['stats.view', 'users.view', 'reports.view', 'logs.view', 'monitor.view', 'alerts.view'],
};

export const rankOf = (role) => RANK[role] ?? 0;
export const isStaff = (role) => STAFF_ROLES.includes(role);

export function createRbac(db) {
  let cache = null;

  async function load() {
    if (cache) return cache;
    const rows = await db.all('SELECT role, perm FROM role_permissions');
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.role)) m.set(r.role, new Set());
      m.get(r.role).add(r.perm);
    }
    cache = m;
    return m;
  }

  /** Заполняет права по умолчанию только в пустой таблице (чтобы не затирать настройки владельца). */
  async function ensureDefaults() {
    const n = await db.get('SELECT COUNT(*) AS n FROM role_permissions');
    if (Number(n.n) === 0) {
      for (const [role, perms] of Object.entries(DEFAULT_PERMS)) {
        for (const p of perms) await db.run('INSERT INTO role_permissions (role, perm) VALUES (?, ?)', [role, p]);
      }
    }
    cache = null;
  }

  async function permsOf(role) {
    if (role === 'owner') return [...PERMS];
    const m = await load();
    return [...(m.get(role) || [])];
  }

  async function can(role, perm) {
    if (role === 'owner') return true;
    if (!isStaff(role)) return false;
    const m = await load();
    return !!m.get(role)?.has(perm);
  }

  async function setPerms(role, perms) {
    if (!EDITABLE_ROLES.includes(role)) throw new HttpError(400, 'Права этой роли изменять нельзя.');
    let clean = [...new Set(perms)].filter((p) => PERMS.includes(p) && p !== 'roles.assign');
    if (role === 'observer') clean = clean.filter((p) => OBSERVER_ALLOWED.includes(p)); // наблюдатель не может получить права на изменения
    await db.tx(async (t) => {
      await t.run('DELETE FROM role_permissions WHERE role = ?', [role]);
      for (const p of clean) await t.run('INSERT INTO role_permissions (role, perm) VALUES (?, ?)', [role, p]);
    });
    cache = null;
    return clean;
  }

  /** Middleware: нужна авторизация и право perm. Права берутся из БД при каждом запросе (через кеш), не из токена. */
  const require = (perm) => async (req, res, next) => {
    try {
      if (!req.user) throw new HttpError(401, 'Войдите в аккаунт, чтобы продолжить.');
      if (!(await can(req.user.role, perm))) throw new HttpError(403, 'Недостаточно прав.');
      next();
    } catch (e) { next(e); }
  };

  /** Можно ли actor применять действие к target (по рангу). */
  function assertCanActOn(actor, target) {
    if (actor.id === target.id) throw new HttpError(403, 'Нельзя применить это действие к самому себе.');
    if (target.role === 'owner') throw new HttpError(403, 'Владельца трогать нельзя.');
    if (rankOf(actor.role) <= rankOf(target.role)) throw new HttpError(403, 'Недостаточно прав для действия над этим пользователем.');
  }

  return { ensureDefaults, permsOf, can, setPerms, require, assertCanActOn, invalidate: () => { cache = null; } };
}
