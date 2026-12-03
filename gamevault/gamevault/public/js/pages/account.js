import { h, icon, fmtDate, avatar } from '../dom.js';
import { api } from '../api.js';
import { state } from '../state.js';
import { starRow, passwordField, strengthMeter, setBusy, showApiError, toast, emptyState } from '../ui.js';

const ROLE = { user: 'Игрок', publisher: 'Издание', admin: 'Администратор' };
const PUB_STATUS = {
  pending: ['badge-warn', 'Заявка на модерации'],
  approved: ['badge-ok', 'Издание подтверждено'],
  rejected: ['badge-danger', 'Заявка отклонена'],
};

export async function accountPage() {
  if (!state.user) return { redirect: '/login?next=' + encodeURIComponent('/account') };
  const u = state.user;
  const { items } = await api('GET', '/auth/my-reviews');

  const fCurrent = passwordField({ name: 'currentPassword', label: 'Текущий пароль', autocomplete: 'current-password', maxlength: 200 });
  const fNew = passwordField({ name: 'newPassword', label: 'Новый пароль', autocomplete: 'new-password', maxlength: 72, hint: 'Минимум 8 символов.' });
  fNew.root.insertBefore(strengthMeter(fNew.input), fNew.root.querySelector('.field-hint'));
  const fConfirm = passwordField({ name: 'confirm', label: 'Повторите новый пароль', autocomplete: 'new-password', maxlength: 72 });
  const errBox = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Сменить пароль');
  const form = h('form', { novalidate: true }, errBox, fCurrent.root, fNew.root, fConfirm.root, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    [fCurrent, fNew, fConfirm].forEach((f) => f.clearError());
    if (!fCurrent.value) return fCurrent.setError('Введите текущий пароль.'), fCurrent.input.focus();
    if (fNew.value.length < 8) return fNew.setError('Пароль: минимум 8 символов.'), fNew.input.focus();
    if (fNew.value !== fConfirm.value) return fConfirm.setError('Пароли не совпадают.'), fConfirm.input.focus();
    setBusy(submit, true);
    try {
      await api('POST', '/auth/change-password', { currentPassword: fCurrent.value, newPassword: fNew.value });
      toast('Пароль изменён. На других устройствах выполнен выход.', 'success');
      form.reset();
      fCurrent.value = fNew.value = fConfirm.value = '';
    } catch (err) {
      showApiError(err, { currentPassword: fCurrent, newPassword: fNew }, errBox);
    } finally {
      setBusy(submit, false);
    }
  });

  const pub = u.publisher;
  const pubBlock = pub
    ? h(
        'div',
        { class: 'panel' },
        h('h2', null, 'Издание'),
        h('p', null, h('strong', null, pub.outletName), ' ', h('span', { class: 'badge ' + PUB_STATUS[pub.status][0] }, PUB_STATUS[pub.status][1])),
        pub.status === 'rejected' && pub.rejectReason ? h('p', { class: 'muted' }, `Причина: ${pub.rejectReason}`) : null,
        h('a', { class: 'btn', href: '/publisher' }, icon('news', { size: 16 }), 'Перейти в кабинет издания')
      )
    : null;

  const reviews = items.length
    ? h('div', null, items.map((r) => h('article', { class: 'review' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, icon('star-fill', { size: 14 })), h('div', null, h('div', { class: 'review-head' }, h('a', { href: `/games/${r.gameSlug}#reviews` }, h('strong', null, r.gameTitle)), starRow(r.rating, 14), h('time', { datetime: r.createdAt }, fmtDate(r.createdAt))), h('p', null, r.body)))))
    : emptyState({ iconName: 'star', title: 'Отзывов пока нет', text: 'Оцените игру из каталога — ваш отзыв появится здесь.', actions: [h('a', { class: 'btn btn-primary', href: '/games' }, 'Открыть каталог')] });

  return {
    title: 'Мой аккаунт | GameVault',
    node: h(
      'div',
      { class: 'container' },
      h('div', { class: 'dash-head' }, h('div', { class: 'profile' }, avatar(u.username, true), h('div', { class: 'who' }, h('h1', null, u.username), h('p', { class: 'muted' }, `${u.email} · ${ROLE[u.role] || u.role}`)))),
      pubBlock,
      h('div', { class: 'panel' }, h('h2', null, 'Мои отзывы'), reviews),
      h('div', { class: 'panel' }, h('h2', null, 'Смена пароля'), form)
    ),
  };
}
