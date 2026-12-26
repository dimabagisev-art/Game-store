// Центр уведомлений, раздел новостей («GameVault News»), мои обращения и баннер ограничений.
import { h, clear, icon, modal, toast } from './ui.js';
import { t } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { reportCategory, reportStatus, sanctionKind, fmtDt, newsCategory, NEWS_CATEGORIES } from './labels.js';

// ---------- Тексты уведомлений ----------
const userName = (id) => C.userName(id);
function coinsText(d) {
  const a = d.amount;
  switch (d.kind) {
    case 'admin_credit': return t('Вам начислено {n} GVC. Причина: {reason}', { n: a, reason: d.reason || '—' });
    case 'admin_debit': return t('С вашего баланса списано {n} GVC. Причина: {reason}', { n: a, reason: d.reason || '—' });
    case 'refund': return t('Вам возвращено {n} GVC. Причина: {reason}', { n: a, reason: d.reason || '—' });
    case 'transfer_in': return t('Вам перевели {n} GVC от {who}', { n: a, who: userName(d.from) });
    default: return t('Изменение баланса GVC: {n}', { n: a });
  }
}
export function describeNotice(n) {
  const d = n.data || {};
  const until = d.expiresAt ? t('до {date}', { date: fmtDt(d.expiresAt) }) : t('бессрочно');
  switch (n.kind) {
    case 'warning': return { ico: 'flag', text: t('Предупреждение от модерации. Причина: {reason}', { reason: d.reason || '—' }) };
    case 'sanction': return { ico: 'shield', text: t('{kind}: {until}. Причина: {reason}', { kind: sanctionKind(d.kind), until, reason: d.reason || '—' }) };
    case 'sanction_revoked': return { ico: 'check', text: t('Ограничение «{kind}» снято.', { kind: sanctionKind(d.kind) }) };
    case 'sanction_expired': return { ico: 'check', text: t('Срок ограничения «{kind}» истёк.', { kind: sanctionKind(d.kind) }) };
    case 'news': return { ico: 'megaphone', text: t('Важное объявление: {title}', { title: d.title || '' }), open: () => openNews({ postId: d.id }) };
    case 'new_device': return { ico: 'lock', text: t('Вход с нового устройства: {label}. Если это были не вы, смените пароль и завершите чужие сеансы.', { label: d.label || '?' }) };
    case 'security': return { ico: 'lock', text: d.what === '2fa_enabled' ? t('Двухфакторная защита включена.') : t('Изменены настройки безопасности.') };
    case 'scheduled_failed': return { ico: 'clock', text: t('Отложенное сообщение не отправлено: изменился состав чата или ключи получателей.'), open: () => d.conversationId && window.gvmSelect?.(d.conversationId) };
    case 'reminder': return { ico: 'bell', text: t('Напоминание о сообщении'), open: () => d.conversationId && window.gvmSelect?.(d.conversationId) };
    case 'report_update': return { ico: 'flag', text: t('Статус вашего обращения №{id}: {status}', { id: d.id, status: reportStatus(d.status) }), open: () => openMyReports({ id: d.id }) };
    case 'evidence_request': return { ico: 'flag', text: t('Модератор просит дополнить обращение №{id}', { id: d.id }), open: () => openMyReports({ id: d.id }) };
    case 'report_reply': return { ico: 'flag', text: t('Новый ответ по обращению №{id}', { id: d.id }), open: () => openMyReports({ id: d.id }) };
    case 'call_missed': return { ico: 'phone', text: d.status === 'busy' ? t('Пропущенный звонок от {name} (вы были заняты)', { name: userName(d.from) }) : t('Пропущенный звонок от {name}', { name: userName(d.from) }), open: () => d.convId && window.gvmSelect?.(d.convId) };
    case 'gift': return { ico: 'gift', text: d.from == null ? t('Вам подарок «{name}» от администрации GameVault', { name: d.name }) : t('{who} подарил(а) вам «{name}»', { who: userName(d.from), name: d.name }), open: () => import('./gifts.js').then((x) => x.openCollection()) };
    case 'coins': return { ico: 'coin', text: coinsText(d), open: () => import('./wallet.js').then((x) => x.openWallet()) };
    default: return { ico: 'bell', text: n.kind };
  }
}

export async function refreshMe() {
  try { const { user } = await A.get('/auth/me'); if (user) { Object.assign(S.me, user); emit('me'); } } catch { /* офлайн */ }
}

export async function loadCounters() {
  try {
    const [n, u] = await Promise.all([A.get('/notices'), A.get('/news/unread-count')]);
    S.unreadNotices = n.unread; S.unreadNews = u.unread;
  } catch { /* не критично */ }
  emit('counters');
}

export async function openNotices() {
  const list = h('div', { class: 'stack' }, h('div', { class: 'spinner' }));
  const m = modal({ title: t('Уведомления'), body: list, wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  try {
    const { items } = await A.get('/notices');
    clear(list);
    if (!items.length) list.append(h('div', { class: 'empty', text: t('Уведомлений пока нет.') }));
    for (const n of items) {
      const d = describeNotice(n);
      list.append(h('div', { class: `setrow ${n.read ? '' : 'unread'}` }, h('div', { style: 'display:flex;gap:10px;align-items:flex-start' }, icon(d.ico), h('div', null, h('div', { text: d.text }), h('div', { class: 'hint', text: fmtDt(n.at) }))),
        d.open ? h('button', { class: 'btn small sec', onclick: () => { m.close(); d.open(); } }, t('Открыть')) : null));
    }
    await A.post('/notices/read');
    S.unreadNotices = 0; emit('counters');
  } catch (e) { clear(list).append(h('div', { class: 'err', text: e.message })); }
}

// ---------- Новости ----------
export async function openNews({ postId } = {}) {
  let cat = '';
  const head = h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px' });
  const list = h('div', { class: 'stack' });
  const body = h('div', { class: 'stack' }, h('div', { class: 'notice' }, icon('megaphone'), ' ', t('Официальный канал GameVault News: сообщения публикует только администрация.')), head, list);
  const m = modal({ title: 'GameVault News', body, wide: true, actions: [{ label: t('Прочитать всё'), kind: 'sec', onClick: async () => { await A.post('/news/read-all'); await load(); loadCounters(); return false; } }, { label: t('Закрыть'), kind: 'sec' }] });
  async function load() {
    const r = await A.get(`/news${cat ? `?category=${cat}` : ''}`);
    clear(head).append(...[['', t('Все')], ...NEWS_CATEGORIES.map((c) => [c, newsCategory(c)])].map(([k, l]) => h('button', { class: `btn small ${cat === k ? '' : 'sec'}`, onclick: () => { cat = k; load(); } }, l)));
    clear(list);
    if (!r.items.length) list.append(h('div', { class: 'empty', text: t('Публикаций пока нет.') }));
    for (const p of r.items) list.append(card(p));
    S.unreadNews = r.unread; emit('counters');
  }
  const card = (p) => h('button', { class: `newscard ${p.read ? '' : 'unread'}`, type: 'button', onclick: () => open(p.id) },
    p.imageUrl ? h('img', { src: p.imageUrl, alt: '', loading: 'lazy' }) : null,
    h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, p.pinned ? icon('pin') : null, h('span', { class: `chip cat-${p.category}`, text: newsCategory(p.category) }), p.read ? null : h('span', { class: 'chip new', text: t('Новое') }), h('span', { class: 'hint', text: fmtDt(p.publishAt || p.createdAt) })),
    h('b', { text: p.title }), h('div', { class: 'hint', text: p.excerpt }));
  async function open(id) {
    try {
      const { post } = await A.get(`/news/${id}`);
      clear(list).append(h('button', { class: 'btn small ghost', onclick: load }, icon('back'), ' ', t('Назад')),
        post.imageUrl ? h('img', { class: 'newsimg', src: post.imageUrl, alt: '' }) : null,
        h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, post.pinned ? icon('pin') : null, h('span', { class: `chip cat-${post.category}`, text: newsCategory(post.category) }), h('span', { class: 'hint', text: fmtDt(post.publishAt || post.createdAt) })),
        h('h3', { text: post.title }), h('div', { style: 'white-space:pre-wrap;word-break:break-word', text: post.body }));
      if (!post.read) { await A.post(`/news/${id}/read`); loadCounters(); }
    } catch (e) { toast(e.message, { error: true }); }
  }
  await load().catch((e) => toast(e.message, { error: true }));
  if (postId) open(postId);
  return m;
}

// ---------- Мои обращения ----------
export async function openMyReports({ id } = {}) {
  const box = h('div', { class: 'stack' }, h('div', { class: 'spinner' }));
  modal({ title: t('Мои обращения'), body: box, wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  async function list() {
    clear(box).append(h('div', { class: 'spinner' }));
    const { items } = await A.get('/reports/mine');
    clear(box);
    if (!items.length) box.append(h('div', { class: 'empty', text: t('Вы пока не отправляли обращений.') }));
    for (const r of items) box.append(h('button', { class: 'newscard', type: 'button', onclick: () => thread(r.id) }, h('div', { class: 'row', style: 'gap:6px' }, h('b', { text: `№${r.id} · ${reportCategory(r.category)}` }), h('span', { class: 'chip', text: reportStatus(r.status) })), h('div', { class: 'hint', text: fmtDt(r.createdAt) }), r.note ? h('div', { text: t('Решение: {note}', { note: r.note }) }) : null));
  }
  async function thread(rid) {
    clear(box).append(h('div', { class: 'spinner' }));
    try {
      const r = await A.get(`/reports/${rid}/thread`);
      const txt = h('textarea', { rows: 3, maxlength: 1000, placeholder: t('Дополнить обращение: опишите ситуацию или приложите текст (по желанию).') });
      const kinds = { created: t('Создано'), reply: t('Ответ сотрудника'), evidence_request: t('Запрос материалов'), evidence: t('Ваши материалы') };
      clear(box).append(h('button', { class: 'btn small ghost', onclick: list }, icon('back'), ' ', t('Назад')),
        h('h3', { text: `№${r.report.id} · ${reportCategory(r.report.category)} · ${reportStatus(r.report.status)}` }),
        r.report.details ? h('p', { style: 'white-space:pre-wrap', text: r.report.details }) : null,
        ...r.events.map((e) => h('div', { class: `ev ${e.mine ? 'mine' : ''}` }, h('div', { class: 'hint', text: fmtDt(e.at) + ' · ' + (kinds[e.kind] || (e.kind.startsWith('status:') ? reportStatus(e.kind.slice(7)) : e.kind)) }), e.note ? h('div', { style: 'white-space:pre-wrap', text: e.note }) : null)),
        ['resolved', 'dismissed'].includes(r.report.status) ? null : h('div', { class: 'stack' }, txt, h('button', { class: 'btn small', onclick: async () => { try { await A.post(`/reports/${rid}/evidence`, { text: txt.value }); toast(t('Отправлено')); thread(rid); } catch (e) { toast(e.message, { error: true }); } } }, t('Отправить'))));
    } catch (e) { toast(e.message, { error: true }); list(); }
  }
  try { id ? await thread(id) : await list(); } catch (e) { clear(box).append(h('div', { class: 'err', text: e.message })); }
}

// ---------- Баннер ограничений ----------
export function restrictionBanner() {
  const el = h('div', { class: 'restr', hidden: true });
  function draw() {
    clear(el);
    const rs = (S.me?.restrictions || []).filter((r) => r.kind !== 'warn' && (!r.expiresAt || Date.parse(r.expiresAt) > Date.now()));
    el.hidden = !rs.length;
    const quarantine = rs.find(r => (r.reason || '').startsWith('Карантин до проверки электронной почты'));
    if (quarantine) {
      el.append(h('div', { class: 'banner bad' }, icon('shield'),
        h('div', { class: 'grow' }, h('b', { text: '🔒 Аккаунт на карантине · Заморожен администрацией' }),
          h('div', { text: 'Доступ ограничен до проверки электронной почты. Обратитесь в поддержку Neyvexa.' })),
        h('button', { class: 'btn small', onclick: () => appeal(quarantine) }, t('Обжаловать'))));
    }
    for (const r of rs) {
      el.append(h('div', { class: 'banner bad' }, icon('shield'), h('div', { class: 'grow' }, h('b', { text: r.kind === 'mute' ? t('Вам запрещено отправлять сообщения') : t('Включена спам-блокировка') }), h('div', { text: t('Причина: {reason}. {until}', { reason: r.reason || '—', until: r.expiresAt ? t('Действует до {date}.', { date: fmtDt(r.expiresAt) }) : t('Бессрочно.') }) })),
        h('button', { class: 'btn small', onclick: () => appeal(r) }, t('Обжаловать'))));
    }
  }
  function appeal(r) {
    const txt = h('textarea', { rows: 4, maxlength: 1000, placeholder: t('Почему ограничение ошибочно? (не короче 10 символов)') });
    modal({ title: t('Обжалование'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Обращение рассмотрит модератор. Ответ придёт в уведомлениях.') }), txt), actions: [
      { label: t('Отмена'), kind: 'sec' },
      { label: t('Отправить'), onClick: async () => { try { await A.post('/reports', { category: 'appeal', sanctionId: r.id, details: txt.value }); toast(t('Обращение отправлено')); } catch (e) { toast(e.message, { error: true }); return false; } } }] });
  }
  draw();
  return { el, draw };
}
