// Подписи категорий, статусов и наказаний — общие для интерфейса пользователя и админ-панели.
import { t, getLocale } from './i18n.js';

export const reportCategory = (c) => ({
  user: t('Жалоба на пользователя'), spam: t('Спам'), abuse: t('Оскорбления или угрозы'), fraud: t('Мошенничество'),
  group: t('Нарушение правил группы'), appeal: t('Апелляция'),
}[c] || c);
export const REPORT_CATEGORIES = ['user', 'spam', 'abuse', 'fraud', 'group', 'appeal'];
export const reportStatus = (s) => ({ new: t('Новая'), reviewing: t('На рассмотрении'), resolved: t('Решена'), dismissed: t('Отклонена') }[s] || s);
export const REPORT_STATUSES = ['new', 'reviewing', 'resolved', 'dismissed'];
export const sanctionKind = (k) => ({ ban: t('Блокировка'), mute: t('Запрет отправки'), warn: t('Предупреждение'), spam: t('Спам-блокировка') }[k] || k);
export const DURATIONS = ['5m', '1h', '24h', '7d', 'permanent'];
export const durationLabel = (d) => ({ '5m': t('5 минут'), '1h': t('1 час'), '24h': t('24 часа'), '7d': t('7 дней'), permanent: t('Навсегда') }[d] || d);
export const roleLabel = (r) => ({ owner: t('Главный администратор'), administrator: t('Администратор'), moderator: t('Модератор'), support: t('Поддержка'), observer: t('Наблюдатель'), user: t('Пользователь') }[r] || r);
export const newsCategory = (c) => ({ news: t('Новости'), updates: t('Обновления'), maintenance: t('Тех. работы'), important: t('Важное') }[c] || c);
export const NEWS_CATEGORIES = ['news', 'updates', 'maintenance', 'important'];
export const fmtDt = (iso) => (iso ? new Date(iso).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const fmtD = (iso) => (iso ? new Date(iso).toLocaleDateString(getLocale(), { dateStyle: 'medium' }) : '—');
/** Значение для <input type=datetime-local> из ISO и обратно (локальное время браузера). */
export const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
export const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
export const staffRoles = ['owner', 'administrator', 'moderator', 'support', 'observer'];
export const isStaff = (u) => !!u && staffRoles.includes(u.role);
export const can = (u, perm) => !!u && (u.role === 'owner' || (u.perms || []).includes(perm));
