// «Прозрачность»: показывает, ЧТО ИМЕННО сервер хранит о последнем сообщении чата, рядом с тем, что видите вы после расшифровки.
import { h, icon, modal, toast } from './ui.js';
import { t } from './i18n.js';
import * as A from './api.js';
import * as C from './core.js';

export async function openTransparency(convId) {
  let d;
  try { d = await A.get(`/conversations/${convId}/transparency`); } catch (e) { toast(e.message, { error: true }); return; }
  const th = C.thread(convId);
  const lastOk = [...(th?.entries || [])].reverse().find((e) => e.kind === 'm' && e.ok && e.payload?.t === 'text');
  const body = h('div', { class: 'stack tpr' });
  body.append(h('div', { class: 'notice' }, icon('lock', 'ico'), ' ', t('Сообщения шифруются на вашем устройстве. Ключи расшифровки есть только у участников чата — сервер хранит лишь зашифрованные данные.')));
  if (!d.last) {
    body.append(h('div', { class: 'empty', text: t('В этом чате пока нет сообщений — показывать нечего. Отправьте сообщение и откройте это окно снова.') }));
  } else {
    const env = String(d.last.envelope || '');
    body.append(h('div', { class: 'tpr-cols' },
      h('div', { class: 'tpr-col srv' },
        h('h4', { text: t('Что хранит сервер') }),
        h('pre', { class: 'tpr-cipher', text: env.slice(0, 260) + (env.length > 260 ? '…' : '') }),
        h('div', { class: 'hint', text: t('Размер конверта: {n} байт. Конвертов у этого сообщения: {k} (по одному на получателя).', { n: d.last.envelopeBytes, k: d.last.envelopes }) })),
      h('div', { class: 'tpr-col me' },
        h('h4', { text: t('Что видите вы') }),
        h('div', { class: 'tpr-plain', text: lastOk ? lastOk.payload.body : t('Последнее сообщение — не текст (файл, голосовое, подарок): сервер так же хранит его только в зашифрованном виде.') }),
        h('div', { class: 'hint', text: t('Расшифровано в вашем браузере приватным ключом, который не покидает устройство.') }))));
    body.append(h('div', { class: 'hint', text: t('Столбцы таблицы сообщений: {cols}. Столбца с текстом сообщения в ней нет.', { cols: d.columns.messages.join(', ') }) }));
  }
  body.append(h('h4', { text: t('Что сервер всё же знает') }),
    h('ul', { class: 'tpr-list' },
      h('li', { text: t('Кто с кем переписывается, время и размер сообщений — это нужно для доставки (метаданные).') }),
      h('li', { text: t('Службу поддержки и бота @Verification сервер читает — они не зашифрованы сквозным шифрованием, не пишите туда секретов.') }),
      h('li', { text: t('Если вы сами пожалуетесь на сообщение и приложите его, модераторы увидят только то, что вы приложили.') })));
  body.append(h('div', { class: 'hint', text: t('Автоматический тест проверяет всю базу данных: открытого текста сообщений там нет. Подробности — в политике конфиденциальности и файле docs/PRIVACY_PROOF.md.') }));
  modal({ title: t('Как мы не читаем вашу переписку'), body, wide: true, actions: [{ label: t('Закрыть'), kind: 'sec' }, { label: t('Политика конфиденциальности'), onClick: () => { window.open('/privacy', '_blank', 'noopener'); return false; } }] });
}
