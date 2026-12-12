// Лента событий чата: звонки и подарки. Это НЕ сообщения: они не шифруются как сообщения, не попадают в поиск
// и не смешиваются с перепиской — только метаданные (кто, когда, чем закончилось).
import { h, icon, fmtDay, fmtClock } from './ui.js';
import { t } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { giftArt, rarityLabel } from './gifts.js';

const TL = new Map(); // convId -> { calls: Map(cid -> entry), gifts: Map(id -> gift), loaded }
const slot = (id) => { let s = TL.get(id); if (!s) TL.set(id, (s = { calls: new Map(), gifts: new Map(), loaded: false, loading: null })); return s; };

export function resetTimeline() { TL.clear(); }

export function loadTimeline(convId, force = false) {
  const s = slot(convId);
  if (s.loading) return s.loading;
  if (s.loaded && !force) return Promise.resolve();
  s.loading = A.get(`/conversations/${convId}/timeline`).then((r) => {
    for (const c of r.calls) s.calls.set(c.cid, c);   // ключ — cid: повторная доставка не создаёт дублей
    for (const g of r.gifts) s.gifts.set(g.id, g);
    s.loaded = true; emit('timeline', convId);
  }).catch(() => {}).finally(() => { s.loading = null; });
  return s.loading;
}
export function addCall(entry) {
  if (!entry) return;
  const s = slot(entry.convId); s.calls.set(entry.cid, entry); emit('timeline', entry.convId);
}

/** Записи ленты чата, упорядоченные по времени: [{ at, kind: 'call'|'gift', data }]. */
export function itemsFor(convId) {
  const s = TL.get(convId); if (!s) return [];
  return [...[...s.calls.values()].map((data) => ({ at: data.startedAt, kind: 'call', data })), ...[...s.gifts.values()].map((data) => ({ at: data.createdAt, kind: 'gift', data }))]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** «12 мин. 35 сек.» */
export function durText(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec >= 3600) return t('{h} ч. {m} мин.', { h: Math.floor(sec / 3600), m: Math.floor((sec % 3600) / 60) });
  if (sec >= 60) return t('{m} мин. {s} сек.', { m: Math.floor(sec / 60), s: sec % 60 });
  return t('{s} сек.', { s: sec });
}

/** Заголовок и вид записи звонка с точки зрения текущего пользователя. */
export function callInfo(e) {
  const out = e.callerId === S.me.id;
  const video = e.kind === 'video';
  const base = video ? t('Видеозвонок') : t('Голосовой звонок');
  let title = base, cls = 'ok', sub = out ? t('Исходящий') : t('Входящий');
  switch (e.status) {
    case 'completed': break;
    case 'missed': title = out ? t('Нет ответа') : t('Пропущенный звонок'); cls = 'bad'; break;
    case 'declined': title = out ? t('Звонок отклонён') : t('Отклонённый звонок'); cls = out ? 'bad' : 'muted'; break;
    case 'cancelled': title = out ? t('Отменённый звонок') : t('Пропущенный звонок'); cls = out ? 'muted' : 'bad'; break;
    case 'busy': title = out ? t('Абонент был занят') : t('Пропущенный звонок'); cls = 'bad'; sub = out ? t('Исходящий') : t('Вы были заняты'); break;
    case 'failed': title = t('Не удалось соединиться'); cls = 'bad'; break;
    default:
  }
  return { out, video, title, cls, sub, base };
}

export function renderCall(e, onCall) {
  const i = callInfo(e);
  const when = `${fmtDay(e.startedAt)}, ${fmtClock(e.startedAt)}`;
  const arrow = i.out ? '↗' : '↙';
  return h('div', { class: 'tlrow' }, h('button', { type: 'button', class: `callrow ${i.cls}`, title: t('Позвонить ещё раз'), 'aria-label': `${i.title}. ${when}. ${t('Позвонить ещё раз')}`, onclick: () => onCall?.(e.convId, i.video) },
    h('span', { class: 'cico' }, icon(i.video ? 'video' : 'phone')),
    h('span', { class: 'ctxt' }, h('b', { text: i.title }), h('span', { class: 'hint', text: `${arrow} ${i.sub} · ${when}` }),
      e.status === 'completed' ? h('span', { class: 'hint', text: `${t('Продолжительность')}: ${durText(e.duration)}` }) : null),
    h('span', { class: 'redial' }, icon('phone'))));
}

export function renderGift(g) {
  const out = g.fromId === S.me.id;
  const who = out ? t('Вы') : C.userName(g.fromId);
  const when = `${fmtDay(g.createdAt)}, ${fmtClock(g.createdAt)}`;
  return h('div', { class: 'tlrow' }, h('div', { class: `giftrow rar-${g.rarity}` }, giftArt(g, 'md'),
    h('span', { class: 'ctxt' }, h('b', { text: out ? t('Вы отправили подарок «{name}»', { name: g.name }) : t('{who} отправил(а) подарок «{name}»', { who, name: g.name }) }),
      h('span', { class: 'hint', text: `${rarityLabel(g.rarity)} · ${when}` }), g.message ? h('span', { class: 'gmsg', text: `«${g.message}»` }) : null)));
}
