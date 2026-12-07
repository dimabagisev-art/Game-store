// Дополнительные функции чатов: папки, темы, временные чаты, отложенные сообщения, напоминания, опросы, защита от мошенников.
// Всё хранится и проверяется на сервере; содержимое сообщений остаётся зашифрованным сквозным шифрованием.
import { h, clear, icon, modal, toast, confirmBox } from './ui.js';
import { t, plural } from './i18n.js';
import { S, emit } from './state.js';
import * as A from './api.js';
import * as C from './core.js';
import { fmtDt, toLocalInput, fromLocalInput } from './labels.js';

// ---------- Темы чатов ----------
export const THEMES = ['default', 'ocean', 'forest', 'sunset', 'midnight', 'rose', 'mono'];
export const themeLabel = (k) => ({ default: t('Стандартная'), ocean: t('Океан'), forest: t('Лес'), sunset: t('Закат'), midnight: t('Полночь'), rose: t('Роза'), mono: t('Монохром') }[k] || k);
export const applyTheme = (el, theme) => { for (const k of THEMES) el.classList.remove('theme-' + k); if (theme && theme !== 'default') el.classList.add('theme-' + theme); };

export function openThemePicker(conv) {
  const cur = conv.me.theme || 'default';
  const grid = h('div', { class: 'themes' }, THEMES.map((k) => h('button', { type: 'button', class: `themeopt theme-${k} ${k === cur ? 'on' : ''}`, onclick: async () => {
    try { await A.put(`/conversations/${conv.id}/theme`, { theme: k === 'default' ? null : k }); await C.refreshConv(conv.id); emit('conv-changed', conv.id); m.close(); } catch (e) { toast(e.message, { error: true }); }
  } }, h('span', { class: 'swatch' }), themeLabel(k))));
  const m = modal({ title: t('Тема чата'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Тема видна только вам и применяется к этому чату.') }), grid), actions: [{ label: t('Закрыть'), kind: 'sec' }] });
}

// ---------- Временный чат (автоудаление) ----------
const TTLS = () => [[null, t('Выключено')], [3600, t('1 час')], [86400, t('1 день')], [604800, t('7 дней')]];
export const ttlLabel = (s) => (TTLS().find(([v]) => v === s) || [0, s ? `${s} c` : ''])[1];
export function openTtl(conv) {
  modal({ title: t('Временный чат'), body: h('div', { class: 'stack' },
    h('p', { class: 'hint', text: t('Новые сообщения будут автоматически удаляться с сервера через выбранное время. Устройства, которые уже получили сообщения, могут сохранить копии — это не защита от скриншотов.') }),
    h('div', { class: 'seg' }, TTLS().map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String((conv.ttlSeconds ?? null) === v), onclick: async (e) => {
      try { await A.put(`/conversations/${conv.id}/ttl`, { seconds: v }); await C.refreshConv(conv.id); emit('conv-changed', conv.id); toast(v ? t('Автоудаление: {time}', { time: l }) : t('Автоудаление выключено')); e.target.closest('.overlay').querySelector('.icon-btn')?.click(); } catch (er) { toast(er.message, { error: true }); }
    } }, l)))), actions: [{ label: t('Закрыть'), kind: 'sec' }] });
}

// ---------- Отложенные сообщения ----------
export function openSchedule(conv, initialText = '') {
  const ta = h('textarea', { rows: 3, maxlength: 8000, placeholder: t('Текст сообщения') }); ta.value = initialText;
  const soon = new Date(Date.now() + 3600_000); soon.setSeconds(0, 0);
  const at = h('input', { type: 'datetime-local', value: toLocalInput(soon.toISOString()) });
  const list = h('div', { class: 'stack' });
  async function load() {
    const { items } = await A.get('/scheduled');
    clear(list);
    const mine = items.filter((x) => x.conversationId === conv.id);
    if (mine.length) list.append(h('h3', { text: t('Запланировано в этом чате') }));
    for (const it of mine) {
      const row = h('div', { class: 'setrow' }, h('div', null, h('div', { class: 'preview', text: '…' }), h('div', { class: 'hint', text: fmtDt(it.sendAt) + (it.status === 'failed' ? ' · ' + t('не отправлено') : '') })),
        h('button', { class: 'btn small sec', onclick: async () => { try { await A.del(`/scheduled/${it.id}`); load(); } catch (e) { toast(e.message, { error: true }); } } }, t('Отменить')));
      list.append(row);
      S.messenger.openScheduled(conv.id, it).then((p) => { row.querySelector('.preview').textContent = p?.body ? String(p.body).slice(0, 120) : t('(не удалось расшифровать)'); });
    }
  }
  modal({ title: t('Отложенное сообщение'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Сообщение шифруется сейчас, а сервер отправит его в указанное время, даже если вы будете не в сети. Если к тому времени изменится состав чата или ключи получателей, отправка будет отменена и вы получите уведомление.') }), ta, h('label', { class: 'field' }, h('span', { text: t('Когда отправить') }), at), list),
    actions: [{ label: t('Закрыть'), kind: 'sec' }, { label: t('Запланировать'), onClick: async () => {
      const body = ta.value.trim(); if (!body) { toast(t('Введите текст'), { error: true }); return false; }
      try { await S.messenger.schedule(S.convs.get(conv.id), body, fromLocalInput(at.value)); toast(t('Сообщение запланировано')); ta.value = ''; await load(); } catch (e) { toast(e.message, { error: true }); }
      return false;
    } }] });
  load().catch(() => {});
}

// ---------- Напоминания ----------
export function openRemind(conv, entry) {
  const preset = (label, ms) => h('button', { class: 'btn small sec', type: 'button', onclick: () => set(new Date(Date.now() + ms)) }, label);
  const custom = h('input', { type: 'datetime-local' });
  async function set(d) {
    try { await A.post(`/conversations/${conv.id}/messages/${entry.id}/remind`, { remindAt: d.toISOString() }); toast(t('Напомню {when}', { when: fmtDt(d.toISOString()) })); m.close(); } catch (e) { toast(e.message, { error: true }); }
  }
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
  const m = modal({ title: t('Напомнить о сообщении'), body: h('div', { class: 'stack' }, h('p', { class: 'hint', text: t('Сервер хранит только номер сообщения и время — текст остаётся на ваших устройствах.') }),
    h('div', { class: 'row', style: 'flex-wrap:wrap' }, preset(t('Через 1 час'), 3600_000), preset(t('Через 3 часа'), 3 * 3600_000), h('button', { class: 'btn small sec', type: 'button', onclick: () => set(tomorrow) }, t('Завтра в 9:00'))),
    h('label', { class: 'field' }, h('span', { text: t('Своё время') }), custom)), actions: [{ label: t('Отмена'), kind: 'sec' }, { label: t('Установить'), onClick: async () => { if (!custom.value) return false; await set(new Date(custom.value)); return false; } }] });
}

// ---------- Папки ----------
export async function loadFolders() {
  try { S.folders = (await A.get('/folders')).items; } catch { S.folders = S.folders || []; }
  emit('folders');
}
export function openFolderManager() {
  const list = h('div', { class: 'stack' });
  const name = h('input', { maxlength: 30, placeholder: t('Название новой папки') });
  async function draw() {
    await loadFolders(); clear(list);
    if (!S.folders.length) list.append(h('div', { class: 'empty', text: t('Папок пока нет. Создайте первую: «Работа», «Семья», «Игры»…') }));
    for (const f of S.folders) list.append(h('div', { class: 'setrow' }, h('div', null, h('b', { text: f.name }), h('div', { class: 'hint', text: `${f.chatIds.length} ${plural(f.chatIds.length, [t('чат'), t('чата'), t('чатов')])}` })),
      h('div', { class: 'row' }, h('button', { class: 'btn small sec', onclick: () => editFolder(f, draw) }, t('Изменить')), h('button', { class: 'btn small ghost', onclick: async () => { if (await confirmBox(t('Удалить папку?'), t('Чаты останутся на месте.'), { danger: true, ok: t('Удалить') })) { await A.del(`/folders/${f.id}`); draw(); } } }, icon('trash')))));
  }
  modal({ title: t('Папки чатов'), body: h('div', { class: 'stack' }, h('div', { class: 'row' }, name, h('button', { class: 'btn small', onclick: async () => { try { const r = await A.post('/folders', { name: name.value }); name.value = ''; await draw(); const f = S.folders.find((x) => x.id === r.id); if (f) editFolder(f, draw); } catch (e) { toast(e.message, { error: true }); } } }, t('Создать'))), list), wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  draw();
}
function editFolder(f, done) {
  const nm = h('input', { value: f.name, maxlength: 30 });
  const sel = new Set(f.chatIds);
  const rows = [...S.convs.values()].sort((a, b) => C.convTitle(a).localeCompare(C.convTitle(b))).map((c) => h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: sel.has(c.id), onchange: (e) => (e.target.checked ? sel.add(c.id) : sel.delete(c.id)) }), h('span', { text: C.convTitle(c) })));
  modal({ title: t('Папка'), body: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', { text: t('Название') }), nm), h('div', { class: 'hint', text: t('Чаты в папке') }), h('div', { style: 'max-height:40vh;overflow:auto', class: 'stack' }, rows)), actions: [{ label: t('Отмена'), kind: 'sec' }, { label: t('Сохранить'), onClick: async () => { try { await A.patch(`/folders/${f.id}`, { name: nm.value, chatIds: [...sel] }); await done(); } catch (e) { toast(e.message, { error: true }); return false; } } }] });
}

// ---------- Опросы в группах (зашифрованные сообщения: сервер не знает ни вопроса, ни голосов) ----------
export function openPollCreate(conv) {
  const q = h('input', { maxlength: 200, placeholder: t('Вопрос') });
  const opts = [h('input', { maxlength: 80, placeholder: t('Вариант 1') }), h('input', { maxlength: 80, placeholder: t('Вариант 2') })];
  const box = h('div', { class: 'stack' }, ...opts);
  const multi = h('input', { type: 'checkbox' });
  const add = h('button', { class: 'btn small sec', type: 'button', onclick: () => { if (opts.length >= 10) return; const i = h('input', { maxlength: 80, placeholder: t('Вариант {n}', { n: opts.length + 1 }) }); opts.push(i); box.append(i); i.focus(); } }, t('Добавить вариант'));
  modal({ title: t('Новый опрос'), body: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', { text: t('Вопрос') }), q), box, add, h('label', { class: 'row' }, multi, h('span', { text: t('Можно выбрать несколько вариантов') }))), actions: [{ label: t('Отмена'), kind: 'sec' }, { label: t('Отправить'), onClick: async () => {
    const options = opts.map((o) => o.value.trim()).filter(Boolean);
    if (!q.value.trim() || options.length < 2) { toast(t('Нужен вопрос и минимум два варианта'), { error: true }); return false; }
    const en = await C.sendPayload(S.convs.get(conv.id), { t: 'poll', q: q.value.trim(), options, multi: multi.checked });
    if (en.status === 'failed') { toast(en.error?.message || t('Не удалось отправить'), { error: true }); return false; }
  } }] });
}
/** Карточка опроса: голоса считаются из служебных сообщений; можно переголосовать. */
export function pollCard(conv, e, votes) {
  const p = e.payload;
  const opts = Array.isArray(p.options) ? p.options.slice(0, 10).map(String) : [];
  const v = votes?.get(e.mid) || new Map();
  const mine = v.get(S.me.id) || new Set();
  const total = [...v.values()].filter((s) => s.size).length;
  const vote = async (i) => {
    const next = new Set(mine);
    if (p.multi) next.has(i) ? next.delete(i) : next.add(i); else { next.clear(); if (!mine.has(i)) next.add(i); }
    try { await S.messenger.sendControl(S.convs.get(conv.id), { op: 'vote', target: e.mid, choices: [...next] }); } catch (er) { toast(er.message, { error: true }); }
  };
  return h('div', { class: 'poll' }, h('div', { class: 'row' }, icon('poll'), h('b', { text: String(p.q || '').slice(0, 200) })),
    ...opts.map((o, i) => {
      const n = [...v.values()].filter((s) => s.has(i)).length;
      const pct = total ? Math.round((n / total) * 100) : 0;
      return h('button', { type: 'button', class: `pollopt ${mine.has(i) ? 'on' : ''}`, onclick: () => vote(i), 'aria-pressed': String(mine.has(i)) },
        h('span', { class: 'bar', style: `width:${pct}%` }), h('span', { class: 'lbl', text: o }), h('span', { class: 'cnt', text: `${n} · ${pct}%` }));
    }),
    h('div', { class: 'hint', text: `${total} ${plural(total, [t('голос'), t('голоса'), t('голосов')])}${p.multi ? ' · ' + t('несколько вариантов') : ''}` }));
}

// ---------- Защита от мошенников (на устройстве: текст сервер не видит) ----------
const LINK_RE = /(https?:\/\/|www\.)/i;
const SCAM_RE = /(\bcvv\b|\bcvc\b|код\s+из\s+(смс|sms)|код\s+з\s+(смс|sms)|номер\s+карт|номер\s+картк|seed\s*phrase|сид[\s-]*фраз|секретн\w+\s+фраз|пароль\s+от|парол[ья]\s+від|срочно\s+переведи|терміново\s+переведи|gift\s*card|подарочн\w+\s+карт|crypto\s+giveaway|раздач\w+\s+крипт|send\s+(me\s+)?(the\s+)?code|verification\s+code|выиграл[иа]?\s+приз|виграл[иа]?\s+приз)/i;
/** Возвращает предупреждение для сообщения от незнакомого человека (или null). */
export function scamNote(conv, e) {
  if (e.senderId === S.me.id || !e.ok || e.deleted || e.payload?.t !== 'text') return null;
  const stranger = conv.kind === 'group' || !C.peerOf(conv)?.isContact;
  const body = String(e.payload.body || '');
  if (SCAM_RE.test(body)) return t('Похоже на мошенничество: никому не сообщайте коды, пароли и данные карт, не переводите деньги по просьбе в чате.');
  if (stranger && LINK_RE.test(body)) return t('Ссылка от человека не из ваших контактов. Не вводите пароли и данные карт на сайтах по таким ссылкам.');
  return null;
}
export function scamBanner(user) {
  if (!user?.scamWarning) return null;
  return h('div', { class: 'banner bad' }, icon('shield'), h('div', { class: 'grow', text: t('На этого пользователя поступило несколько жалоб на спам или мошенничество. Будьте осторожны: не переходите по ссылкам и не передавайте личные данные.') }));
}
