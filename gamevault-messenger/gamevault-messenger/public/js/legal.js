// Юридические страницы: политика конфиденциальности и условия использования (ru / uk / en).
// Тексты хранятся здесь целиком и не проходят через t(): у каждого языка свой полный текст.
import { h, clear } from './ui.js';
import { getLang } from './i18n.js';
import { S } from './state.js';
import { privacySections, POLICY_DATE, POLICY_VERSION } from './legal-privacy.js';

const UPDATED = '2026-12-12';

const TXT = {
  ru: {
    privacy: 'Политика конфиденциальности', terms: 'Условия использования', back: 'Назад', updated: 'Редакция от',
    accept: (a, b) => [ 'Я принимаю ', a, ' и ', b, ' и подтверждаю, что мне не меньше 14 лет' ],
    acceptErr: 'Нужно принять условия и политику конфиденциальности.',
    contact: (d, mail) => mail ? `Связаться с нами по вопросам данных и жалобам: ${mail}.` : 'Связаться с нами по вопросам данных и жалобам можно через форму обращения в приложении (меню → Поддержка) или у администратора сервиса.',
    termsSections: () => [
      ['1. Общие положения', ['Регистрируясь и пользуясь GameVault Messenger, вы принимаете эти условия и политику конфиденциальности. Если вы не согласны — не пользуйтесь сервисом.']],
      ['2. Аккаунт', ['Вы отвечаете за сохранность пароля, 2FA и ключей шифрования. Не передавайте доступ другим. Одному человеку — один аккаунт. Указывайте достоверный email.']],
      ['3. Что запрещено', [
        'Публиковать и пересылать противоправный контент, в том числе материалы с сексуальной эксплуатацией детей, призывы к насилию, угрозы, травлю, разжигание ненависти.',
        'Распространять пиратские копии игр и программ, ключи активации неизвестного происхождения, взломы и читы, нарушающие чужие права; нарушать авторские права и товарные знаки.',
        'Мошенничество, фишинг, вредоносные программы, спам и массовые рассылки, выдача себя за другого человека или администрацию.',
        'Обходить защиту сервиса, злоупотреблять подарками и виртуальной валютой (создание нескольких аккаунтов ради бонусов, эксплуатация ошибок).',
      ]],
      ['4. Модерация', ['Из-за сквозного шифрования мы не читаем личные чаты, но реагируем на жалобы пользователей и на технические сигналы (спам, злоупотребления). Мы можем предупредить, ограничить отправку сообщений, временно или навсегда заблокировать аккаунт. Вы можете подать апелляцию.']],
      ['5. GameVault Coins (GVC), подарки', [
        'GVC и подарки — виртуальные элементы сервиса. Это не деньги и не электронные деньги: за них нельзя получить реальные деньги, их нельзя продать или обменять вне сервиса. Сейчас GVC не продаются за реальные деньги и в сервисе нет азартных игр или ставок.',
        'Начисления, цены и бонусы определяет сервис и может их изменять. Баланс считается на сервере. При ошибках и злоупотреблениях администрация может скорректировать баланс или отозвать подарок с записью причины в журнале.',
        'Подарок после передачи принадлежит одному владельцу; возврат возможен только при ошибке сервиса.',
      ]],
      ['6. Каталог игр и контент', ['Названия игр, торговые марки и изображения принадлежат их правообладателям и используются только для информации. Если вы правообладатель и считаете, что материал нарушает ваши права, сообщите нам — мы проверим и при необходимости удалим материал.']],
      ['7. Доступность и ответственность', ['Сервис предоставляется «как есть», без гарантии бесперебойной работы. Мы не отвечаем за потерю данных из-за утраты ключей шифрования и устройств, за сбои сторонних провайдеров и за действия других пользователей, в пределах, допускаемых законом.']],
      ['8. Прекращение', ['Вы можете удалить аккаунт в любой момент. Мы можем заблокировать аккаунт при нарушении этих условий.']],
      ['9. Изменения', ['Условия могут изменяться. Продолжая пользоваться сервисом после уведомления об изменениях, вы принимаете новую редакцию.']],
    ],
  },
  uk: {
    privacy: 'Політика конфіденційності', terms: 'Умови використання', back: 'Назад', updated: 'Редакція від',
    accept: (a, b) => [ 'Я приймаю ', a, ' та ', b, ' і підтверджую, що мені не менше 14 років' ],
    acceptErr: 'Потрібно прийняти умови та політику конфіденційності.',
    contact: (d, mail) => mail ? `Зв’язатися з нами з питань даних і скарг: ${mail}.` : 'Зв’язатися з нами з питань даних і скарг можна через форму звернення в застосунку (меню → Підтримка) або в адміністратора сервісу.',
    termsSections: () => [
      ['1. Загальні положення', ['Реєструючись і користуючись GameVault Messenger, ви приймаєте ці умови та політику конфіденційності. Якщо ви не згодні — не користуйтеся сервісом.']],
      ['2. Акаунт', ['Ви відповідаєте за збереження пароля, 2FA і ключів шифрування. Не передавайте доступ іншим. Одній людині — один акаунт. Вказуйте достовірний email.']],
      ['3. Що заборонено', [
        'Публікувати й пересилати протиправний контент, зокрема матеріали із сексуальною експлуатацією дітей, заклики до насильства, погрози, цькування, розпалювання ненависті.',
        'Поширювати піратські копії ігор і програм, ключі активації невідомого походження, зломи й читі, що порушують чужі права; порушувати авторські права й торгові марки.',
        'Шахрайство, фішинг, шкідливі програми, спам і масові розсилки, видавання себе за іншу людину чи адміністрацію.',
        'Обходити захист сервісу, зловживати подарунками й віртуальною валютою (кілька акаунтів заради бонусів, експлуатація помилок).',
      ]],
      ['4. Модерація', ['Через наскрізне шифрування ми не читаємо особисті чати, але реагуємо на скарги користувачів і технічні сигнали (спам, зловживання). Ми можемо попередити, обмежити надсилання повідомлень, тимчасово або назавжди заблокувати акаунт. Ви можете подати апеляцію.']],
      ['5. GameVault Coins (GVC), подарунки', [
        'GVC і подарунки — віртуальні елементи сервісу. Це не гроші й не електронні гроші: за них не можна отримати реальні гроші, їх не можна продати чи обміняти поза сервісом. Наразі GVC не продаються за реальні гроші, а в сервісі немає азартних ігор чи ставок.',
        'Нарахування, ціни й бонуси визначає сервіс і може їх змінювати. Баланс рахується на сервері. У разі помилок і зловживань адміністрація може скоригувати баланс або відкликати подарунок із записом причини в журналі.',
        'Подарунок після передачі належить одному власнику; повернення можливе лише у разі помилки сервісу.',
      ]],
      ['6. Каталог ігор і контент', ['Назви ігор, торгові марки та зображення належать їхнім правовласникам і використовуються лише для інформації. Якщо ви правовласник і вважаєте, що матеріал порушує ваші права, повідомте нас — ми перевіримо й за потреби видалимо матеріал.']],
      ['7. Доступність і відповідальність', ['Сервіс надається «як є», без гарантії безперебійної роботи. Ми не відповідаємо за втрату даних через втрату ключів шифрування та пристроїв, за збої сторонніх провайдерів і за дії інших користувачів у межах, дозволених законом.']],
      ['8. Припинення', ['Ви можете видалити акаунт будь-коли. Ми можемо заблокувати акаунт у разі порушення цих умов.']],
      ['9. Зміни', ['Умови можуть змінюватися. Продовжуючи користуватися сервісом після повідомлення про зміни, ви приймаєте нову редакцію.']],
    ],
  },
  en: {
    privacy: 'Privacy Policy', terms: 'Terms of Use', back: 'Back', updated: 'Last updated',
    accept: (a, b) => [ 'I accept the ', a, ' and ', b, ' and confirm that I am at least 14 years old' ],
    acceptErr: 'You need to accept the Terms and the Privacy Policy.',
    contact: (d, mail) => mail ? `Contact us about data requests and complaints: ${mail}.` : 'You can contact us about data requests and complaints through the in-app support form (menu → Support) or the service administrator.',
    termsSections: () => [
      ['1. General', ['By registering and using GameVault Messenger you accept these Terms and the Privacy Policy. If you do not agree, do not use the service.']],
      ['2. Account', ['You are responsible for your password, 2FA and encryption keys. Do not share access. One person, one account. Provide a valid email.']],
      ['3. What is prohibited', [
        'Posting or sending illegal content, including child sexual exploitation material, incitement to violence, threats, harassment and hate speech.',
        'Distributing pirated copies of games or software, activation keys of unknown origin, hacks and cheats that infringe others’ rights; infringing copyrights or trademarks.',
        'Fraud, phishing, malware, spam and mass mailings, impersonating another person or the administration.',
        'Bypassing service protections or abusing gifts and virtual currency (multiple accounts for bonuses, exploiting bugs).',
      ]],
      ['4. Moderation', ['Because of end-to-end encryption we do not read private chats, but we act on user reports and technical signals (spam, abuse). We may warn you, restrict sending messages, or suspend or permanently ban an account. You can appeal.']],
      ['5. GameVault Coins (GVC) and gifts', [
        'GVC and gifts are virtual items of the service. They are not money or e-money: they cannot be exchanged for real money, sold or traded outside the service. GVC are currently not sold for real money, and the service has no gambling or betting.',
        'Rewards, prices and bonuses are set by the service and may change. Balances are calculated on the server. In case of errors or abuse, the administration may adjust a balance or revoke a gift, recording the reason in the log.',
        'A gift belongs to one owner after transfer; a refund is possible only for a service error.',
      ]],
      ['6. Game catalog and content', ['Game names, trademarks and images belong to their owners and are shown for information only. If you are a rights holder and believe material infringes your rights, tell us — we will review it and remove it if needed.']],
      ['7. Availability and liability', ['The service is provided “as is” with no guarantee of uninterrupted operation. To the extent permitted by law, we are not responsible for data loss caused by lost encryption keys or devices, third-party provider outages, or other users’ actions.']],
      ['8. Termination', ['You may delete your account at any time. We may suspend an account that violates these Terms.']],
      ['9. Changes', ['The Terms may change. By continuing to use the service after notice of changes you accept the new version.']],
    ],
  },
};

const tx = () => TXT[getLang()] || TXT.ru;

/** Фрагменты для галочки согласия при регистрации: ссылки открываются в новой вкладке, чтобы не потерять форму. */
export function acceptLabel() {
  const T = tx();
  const a = h('a', { href: '/terms', target: '_blank', rel: 'noopener', text: T.terms });
  const b = h('a', { href: '/privacy', target: '_blank', rel: 'noopener', text: T.privacy });
  return T.accept(a, b);
}
export const acceptError = () => tx().acceptErr;

/** Ссылки внизу экранов входа и в настройках. */
export function legalLinks(go) {
  const T = tx();
  const link = (path, label) => h('a', { href: path, onclick: go ? (e) => { e.preventDefault(); go(path); } : null, target: go ? null : '_blank', rel: 'noopener', text: label });
  return h('div', { class: 'legal-links' }, link('/terms', T.terms), ' · ', link('/privacy', T.privacy));
}

export function renderLegal(root, kind, { go }) {
  const T = tx();
  const days = S.config?.retentionDays || 90;
  const lang = getLang();
  const isPrivacy = kind !== 'terms';
  // Політика конфіденційності юридично чинна українською та англійською; для російського інтерфейсу показуємо українську версію
  const plang = lang === 'en' ? 'en' : 'uk';
  const secs = isPrivacy
    ? privacySections(plang, { ipDays: days, msgDays: S.config?.messageRetentionDays ?? 90, email: S.config?.contactEmail, operator: S.config?.operatorName })
    : T.termsSections();
  document.title = `${kind === 'terms' ? T.terms : T.privacy} — GameVault`;
  clear(root).append(h('main', { class: 'auth legal' }, h('article', { class: 'auth-card legal-card' },
    h('a', { class: 'legal-back', href: '/', onclick: (e) => { e.preventDefault(); go('/'); }, text: '← ' + T.back }),
    h('h1', { text: kind === 'terms' ? T.terms : T.privacy }),
    h('p', { class: 'hint', text: isPrivacy ? `${plang === 'en' ? 'Version' : 'Версія'} ${POLICY_VERSION} · ${T.updated}: ${POLICY_DATE}` : `${T.updated}: ${UPDATED}` }),
    isPrivacy && lang === 'ru' ? h('div', { class: 'notice' }, 'Политика конфиденциальности юридически действует на украинском и английском языках. Русская версия не предоставляется; ниже — украинский текст.') : null,
    ...secs.flatMap(([title, paras]) => [h('h2', { text: title }), ...paras.map((p) => h('p', { text: p }))]),
    isPrivacy ? null : h('h2', { text: '✉' }),
    isPrivacy ? null : h('p', { text: T.contact(days, S.config?.contactEmail) }),
    h('div', { class: 'links' }, h('a', { href: kind === 'terms' ? '/privacy' : '/terms', onclick: (e) => { e.preventDefault(); go(kind === 'terms' ? '/privacy' : '/terms'); }, text: kind === 'terms' ? T.privacy : T.terms })),
  )));
}
