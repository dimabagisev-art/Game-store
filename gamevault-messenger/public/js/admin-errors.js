import { h } from './ui.js';
import { t } from './i18n.js';
import { CALL_CODES } from './admin-monitor.js';

export function viewErrorCodes(pane) {
  const retry = t('Обновите данные перед повтором.');
  const wait = t('Подождите перед повтором.');
  const access = t('Проверьте права и статус аккаунта.');
  const logs = t('Проверьте системный журнал.');
  const audio = t('Проверьте устройство и разрешения браузера.');
  const network = t('Проверьте сеть, WebSocket и TURN.');
  const normal = t('Не требует вмешательства.');
  const groups = [
    ['HTTP',[
      ['400',t('Некорректный запрос'),t('Проверьте введённые данные.')],
      ['401',t('Требуется авторизация'),t('Войдите заново.')],
      ['402',t('Требуется оплата или пополнение'),t('Проверьте цену и баланс.')],
      ['403',t('Доступ запрещён'),access],['404',t('Объект не найден'),retry],
      ['409',t('Конфликт состояния'),retry],['410',t('Срок истёк'),t('Запросите новое подтверждение.')],
      ['413',t('Превышен размер запроса'),t('Уменьшите размер файла.')],
      ['423',t('Операция заблокирована'),t('Проверьте ограничения кошелька.')],
      ['428',t('Сначала задайте PIN кошелька.'),t('Откройте настройки кошелька.')],
      ['429',t('Слишком много запросов'),wait],['500',t('Ошибка сервера'),logs],
      ['502',t('Ошибка внешнего сервиса'),t('Проверьте провайдера изображений.')],
      ['503',t('Сервис недоступен'),t('Проверьте сервер и базу данных.')],
    ]],
    ['API',[
      ['offline',t('Нет соединения с сервером.'),network],
      ['banned',t('Аккаунт заблокирован'),access],['muted',t('Запрет отправки сообщений'),access],
      ['captcha_required',t('Пройдите проверку.'),t('Повторите вход после проверки.')],
      ['totp_required',t('Введите код 2FA'),t('Проверьте время на устройстве.')],
      ['email_not_verified',t('Подтвердите email'),t('Проверьте почту.')],
      ['key_changed',t('Ключ собеседника обновился. Повторите отправку.'),retry],
      ['members_changed',t('Состав участников изменился. Повторите отправку.'),retry],
      ['no_key',t('Нет ключа шифрования'),t('Проверьте ключи на устройствах.')],
      ['rate_limited · slow_down · limit',t('Слишком много запросов'),wait],
      ['spam_blocked',t('Спам-блокировка'),access],['duplicate',t('Повторный запрос'),retry],
      ['not_available',t('Недоступно'),retry],['already_claimed',t('Уже получено'),retry],
      ['claim_required',t('Имя нужно приобрести в кошельке.'),t('Проверьте цену и баланс.')],
      ['insufficient_funds',t('Недостаточно средств'),t('Проверьте цену и баланс.')],
      ['bad_pin',t('Неверный PIN'),t('Не повторяйте ввод наугад.')],
      ['pin_required',t('Сначала задайте PIN кошелька.'),t('Откройте настройки кошелька.')],
      ['pin_locked',t('Слишком много неверных попыток. Попробуйте позже.'),wait],
      ['frozen',t('Кошелёк заморожен.'),t('Проверьте ограничения кошелька.')],
      ['delayed',t('Задержка после смены PIN'),wait],['daily_limit',t('Дневной лимит'),wait],
      ['expired',t('Время подтверждения истекло. Начните заново.'),retry],
      ['not_pending',t('Операция уже обработана'),retry],['rate_changed',t('Курс изменился'),retry],
      ['provider_not_configured',t('Провайдер не настроен'),t('Проверьте провайдера изображений.')],
    ]],
    [t('Звонки'),[
      ...Object.entries(CALL_CODES()).map(([code,meaning])=>[code,meaning,
        /^(CALL_REJECTED|CALL_TIMEOUT|hangup_before_connect)$/.test(code) ? normal :
        code === 'UNSUPPORTED_BROWSER' ? t('Используйте современный браузер и HTTPS.') :
        /MIC|CAMERA|DEVICE|MEDIA|callee_media_error/.test(code) ? audio : network]),
      ['rate',t('Слишком много звонков подряд. Подождите минуту.'),wait],
      ['forbidden',t('Звонок невозможен'),access],['glare',t('Одновременный вызов'),t('Примите входящий звонок.')],
      ['self_busy',t('Вы уже в звонке'),normal],['offline',t('Собеседник не в сети'),wait],
      ['in_call',t('Пользователь разговаривает'),wait],['busy_other',t('Абонент занят другим вызовом'),wait],
      ['no_answer',t('Нет ответа'),wait],['max_duration',t('Достигнут лимит времени'),normal],
      ['media_error',t('Ошибка медиа'),audio],['caller_offline · both_offline',t('Связь потеряна'),network],
      ['sweep',t('Очистка зависшего звонка'),logs],['logout · 4001',t('Сеанс завершён'),t('Войдите заново.')],
    ]],
    [t('Игры'),[
      ['illegal',t('Повторные недопустимые ходы'),t('Изучите партию в разделе «Игры».')],
      ['fair',t('Совпало несколько признаков'),t('Сравните ходы, историю и повторный анализ в отчёте.')],
      ['focus',t('Вкладка часто скрывалась'),t('Смена окна сама по себе не доказывает нарушение.')],
      ['timing',t('Ровные интервалы в нескольких партиях'),t('Изучите партию в разделе «Игры».')],
      ['409',t('Позиция изменилась. Обновите партию.'),retry],
    ]],
  ];
  const search = h('input',{type:'search',placeholder:t('Поиск по коду или описанию'),'aria-label':t('Поиск по коду или описанию')});
  const filter = h('select',{'aria-label':t('Категория')},h('option',{value:'',text:t('Все')}),
    groups.map(([name])=>h('option',{value:name,text:name})));
  const list = h('div',{class:'codebook'});
  const count = h('span',{class:'hint','aria-live':'polite'});
  function draw() {
    const q=search.value.trim().toLowerCase();
    list.replaceChildren();
    for(const [group,entries] of groups) {
      if(filter.value && group!==filter.value) continue;
      for(const [code,meaning,fix] of entries) {
        if(![group,code,meaning,fix].join(' ').toLowerCase().includes(q)) continue;
        list.append(h('div',{class:'code-row'},h('div',null,h('code',{text:code}),h('div',{class:'hint',text:group})),
          h('div',null,h('b',{text:meaning}),h('div',{class:'hint',text:fix}))));
      }
    }
    count.textContent = String(list.childElementCount);
    if (!list.childElementCount) list.append(h('div',{class:'empty',text:t('Ничего не найдено')}));
  }
  search.oninput = filter.onchange = draw;
  pane.append(h('div',{class:'row code-search'},search,filter,count),list);
  draw();
}
