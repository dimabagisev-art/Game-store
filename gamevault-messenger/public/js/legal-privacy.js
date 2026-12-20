// Політика конфіденційності / Privacy Policy — текст українською та англійською.
// Модуль без залежностей (його імпортує і клієнт, і тест на однакову структуру версій).
// ВАЖЛИВО: кожне твердження тут має відповідати коду (див. docs/LEGAL_REVIEW_RU.md). Не додавайте обіцянок, яких код не виконує.
// Правило синхронізації: в обох мовах однакова кількість розділів і абзаців; змінюючи один — змінюйте й інший.

export const POLICY_VERSION = '3.1';
export const POLICY_DATE = '2026-12-20';

/**
 * @param {'uk'|'en'} lang
 * @param {{ipDays:number, msgDays:number, email?:string|null, operator?:string|null}} o
 *   ipDays — строк зберігання IP та технічних даних; msgDays — строк зберігання зашифрованих повідомлень (0 — не видаляються автоматично)
 * @returns {Array<[string, string[]]>} розділи: [заголовок, абзаци]
 */
export function privacySections(lang, o) {
  const d = o.ipDays, m = o.msgDays;
  const L = lang === 'en' ? EN : UK;
  return L(d, m, o.email || null, o.operator || null);
}

const UK = (d, m, email, operator) => [
  ['1. Хто ми та про що ця політика', [
    `Ця політика пояснює, як сервіс GameVault Messenger (далі — «Сервіс») обробляє персональні дані користувачів. Володільцем (контролером) персональних даних є ${operator ? operator : 'власник і адміністратор Сервісу (особа, яка його розгортає та підтримує)'}. Сервіс — це месенджер із наскрізним шифруванням, каталог ігор, віртуальні подарунки та віртуальна валюта GameVault Coins (GVC).`,
    'Сервіс працює на безкоштовних (або базових) тарифах сторонніх хостинг-провайдерів і баз даних. Це впливає на надійність і безпеку; деталі — у розділах 8 і 9.',
    email ? `Контакт з питань персональних даних і скарг: ${email}.` : 'Контакт з питань персональних даних і скарг: форма звернення в застосунку (меню → Підтримка) або адміністратор Сервісу.',
  ]],
  ['2. Які дані ми обробляємо', [
    'Акаунт: ім’я користувача, відображуване ім’я, email, хеш пароля (сам пароль ми не зберігаємо), мова, роль і статус акаунта, дати створення та останньої активності, налаштування приватності; за вашим вибором — дані двофакторного захисту (секрет TOTP, хеші резервних кодів).',
    'Профіль і соціальні дані: опис, статус, фото профілю, список контактів, заблоковані користувачі, папки чатів, налаштування чатів (архів, вимкнення сповіщень), назви та зображення груп.',
    'Повідомлення, файли, зображення та голосові повідомлення: зберігаються на сервері лише в зашифрованому вигляді (наскрізне шифрування). Сюди ж належать зашифровані відкладені повідомлення та нагадування.',
    'Метадані листування: відправник, чат, час, порядковий номер і розмір повідомлення, тип (зміст чи службова дія — редагування, реакція, закріплення), позначки редагування та видалення, позиції доставки та прочитання (залежно від ваших налаштувань приватності).',
    'Ключі: публічні ключі шифрування та резервна копія ключів, яку ваш пристрій шифрує вашою парольною фразою до відправлення; сервер бачить лише зашифрований блок.',
    'Ігри. Сервер зберігає учасників, позиції, ходи й час шахових партій, вибір бота та тренера, скарги, сигнали автоматичної перевірки й рішення модераторів. Працівники з відповідними правами можуть переглядати партії, що потрапили на перевірку. Завершені партії та пов’язані звернення очищаються після 30 днів, коли обмеження вже не діє. Запис рішення в журналі дій зберігається за правилами цього журналу. Рекорд гри «Імпульс» та налаштування тренування зберігаються у браузері.',
    `Дзвінки: історія дзвінків (учасники, час, голос чи відео, статус, тривалість, причина завершення). Аудіо та відео передаються напряму між пристроями (WebRTC) і не записуються та не зберігаються Сервісом. Для встановлення з’єднання використовується сервер STUN (за замовчуванням публічний сервер Google, stun.l.google.com), а за налаштування — TURN-сервер; такий сервер і ваш співрозмовник можуть бачити вашу IP-адресу під час з’єднання.`,
    'Подарунки та GVC: баланс гаманця, історія операцій, отримані й надіслані подарунки, короткі повідомлення до подарунків (вони не мають наскрізного шифрування).',
    'Звернення та модерація: скарги, пояснення та уривки переписки, які ви самі вирішили додати до скарги (вони передаються серверу у відкритому вигляді), рішення модераторів, попередження й обмеження, апеляції.',
    `Технічні дані: IP-адреса та тип пристрою/браузера (user-agent) у сеансах входу; список відомих пристроїв (хеш пристрою та мітка); IP-адреса у записах журналу дій; антиспам-мітки (тип події, час і односторонній «відбиток» повідомлення, з якого неможливо відновити текст, але можна виявити однакові повідомлення); одноразові токени для листів. Строки зберігання — у розділі 5.`,
    'На вашому пристрої: сеансова cookie (необхідна для входу, недоступна скриптам), приватні ключі шифрування та налаштування інтерфейсу в сховищі браузера. Рекламних і аналітичних cookie та трекерів Сервіс не використовує.',
    "GVAM, NFT і гаманець: баланс GVAM (внутрішня віртуальна одиниця, не гроші й не криптовалюта), історія обмінів і угод, колекція NFT та історія їх власників, оголошення на ринку, обрані NFT, налаштування приватності колекції. PIN-код гаманця зберігається лише як хеш із сіллю (scrypt); сам PIN ми не зберігаємо. Також зберігаються журнал підтверджень операцій (без PIN), налаштування безпеки гаманця (заморожування, автоблокування) і хеш ключа відновлення пароля, якщо ви його створили.",
    "Імена користувача на ринку, оформлення та верифікація: історія змін і продажів імен користувача, обране оформлення профілю (подарунок, NFT чи колір), статус верифікації (вид, хто й коли надав) та заявки на верифікацію.",
    "Служба підтримки: звернення до підтримки та їхні повідомлення зберігаються на сервері у відкритому (не наскрізно зашифрованому) вигляді, оскільки їх мають читати співробітники підтримки. Не надсилайте туди паролі, PIN-коди чи приватні ключі.",
    "Студія подарунків (лише адміністрація): завантажені зображення та чернетки колекцій. Перетворення вашого фото на NFT-картинку виконується локально у вашому браузері й нікуди не надсилається, доки ви самі не завантажите результат. Зовнішній сервіс генерації зображень підключається лише за налаштуванням адміністратора; якщо він підключений, текстовий опис надсилається провайдеру.",
  ]],
  ['3. Що сервер бачить, а що ні (наскрізне шифрування)', [
    'За задумом реалізації вміст повідомлень і файлів шифрується на вашому пристрої (ECDH P-256, HKDF, AES-GCM) до відправлення. Приватні ключі розшифрування створюються й зберігаються на ваших пристроях; Сервер має лише публічні ключі та зашифровані дані й не має ключів для розшифрування. Тому адміністрація не може прочитати ваші особисті повідомлення та файли.',
    'Сервер не зашифровує і тому бачить: метадані листування (розділ 2), назви та зображення груп, дані профілю, тексти скарг і додані до них уривки, повідомлення до подарунків, IP-адресу та технічні дані сеансів, службові події дзвінків.',
    'Обмеження: це веб-застосунок, і його код завантажується з сервера. Наскрізне шифрування захищає від читання збережених даних, але не може гарантувати захист у разі компрометації сервера або підміни коду застосунку. Якщо ви втратите всі пристрої та не збережете резервну копію ключів, старі повідомлення відновити неможливо.',
    "Виняток: «@Verification» — це службовий бот, який працює на сервері. Ваші заявки та відповіді в чаті з ботом, а також звернення до підтримки не є наскрізно зашифрованими: їх бачать сервер і уповноважені співробітники. Приватні чати між користувачами це не стосується.",
  ]],
  ['4. Цілі та правові підстави', [
    'Надання Сервісу (реєстрація, вхід, чати, дзвінки, подарунки, гаманець) — виконання договору з вами (Умови використання).',
    'Безпека, захист від шахрайства та спаму, розгляд скарг, ведення журналу дій — законні інтереси володільця й користувачів у безпеці Сервісу.',
    'Подання електронної пошти для підтвердження адреси та відновлення пароля, а також ваша згода, що надається під час реєстрації (позначка в формі), — для відповідних операцій. Згоду можна відкликати видаленням акаунта або зверненням до нас.',
    'Виконання вимог закону та законних запитів уповноважених органів — виконання юридичного обов’язку. Ми не продаємо дані й не використовуємо їх для реклами чи профілювання.',
  ]],
  ['5. Строки зберігання', [
    m ? `Зашифровані повідомлення та файли (разом із конвертами, закріпленнями та нагадуваннями) зберігаються не довше ${m} днів з моменту відправлення, після чого автоматично видаляються сервером; разом із ними видаляються службові записи про ці повідомлення (метадані). Користувач може видалити повідомлення раніше — тоді його зашифрований вміст видаляється одразу, а службовий запис-мітка залишається до закінчення цього строку. Для тимчасових чатів діє їхній коротший строк.` : 'Зашифровані повідомлення та файли зберігаються, доки їх не видалять учасники чату або не спрацює автовидалення тимчасових чатів; загального автоматичного строку в цьому розгортанні не встановлено.',
    `IP-адреси та user-agent у сеансах входу зберігаються ${d} днів, після чого замінюються позначкою «IP видалено» (user-agent видаляється). Сеанси, якими не користувалися ${d} днів, видаляються. IP-адреси у записах журналу дій також зберігаються ${d} днів, після чого замінюються позначкою «IP видалено»; решта запису залишається.`,
    `Відомі пристрої, антиспам-мітки та токени листів зберігаються не довше ${d} днів (антиспам-мітки зазвичай видаляються протягом доби).`,
    'Журнал дій адміністрації та безпеки (блокування, попередження, рішення за скаргами, зміни ролей, нарахування та списання GVC, видача подарунків тощо) зберігається без обмеження строку, доки Сервіс працює. Обґрунтування: захист від зловживань і внутрішніх порушень, можливість розглянути апеляції та спори щодо рішень і балансу, неможливість непомітно змінити записи (журнал лише додається і захищений ланцюжком контрольних сум). У журналі немає текстів повідомлень, паролів і ключів, а IP-адреси зникають через ' + d + ' днів. Після видалення акаунта записи журналу залишаються з числовим ідентифікатором без імені та email.',
    'Акаунт, профіль, контакти та налаштування зберігаються, доки існує акаунт. Історія дзвінків, подарунки та операції GVC зберігаються, доки існує акаунт, а після його видалення залишаються пов’язаними лише з числовим ідентифікатором знеособленого акаунта. Скарги, рішення модерації та пов’язані записи зберігаються, доки це потрібно для розгляду, апеляцій і захисту від повторних порушень; автоматичного видалення для них зараз немає.',
    'Резервні копії та журнали постачальників (розділ 7) існують за їхніми правилами; ми не контролюємо їхній строк, тому видалені дані можуть ще деякий час зберігатися в них.',
    "Закриті звернення до підтримки видаляються автоматично через строк, що дорівнює строку зберігання технічних даних, указаному вище. Журнал економічних дій адміністрації (зміни курсу, коригування балансів із причиною) ведеться як незмінний журнал безпеки. Історія угод і володіння NFT зберігається, доки існує відповідний запис, щоб підтверджувати права власності й розв’язувати суперечки.",
  ]],
  ['6. Видалення акаунта та запити користувачів', [
    'Ви можете видалити акаунт у налаштуваннях. Тоді видаляються: email, пароль, імʼя, опис і фото, сеанси та токени, контакти та блокування, резервна копія ключів, зашифровані конверти, адресовані вам, ваше членство в групах та чат «Обране». Акаунт знеособлюється (імʼя «Видалений акаунт»).',
    'Що залишається: публічні ключі шифрування; зашифровані повідомлення, які ви надіслали співрозмовникам, — до закінчення строку з розділу 5 або доки їх не видалять; знеособлений запис акаунта з числовим ідентифікатором; записи журналу дій, історія дзвінків, подарунки та операції GVC, пов’язані з цим ідентифікатором; скарги та рішення модерації. Ми не стверджуємо, що це видалення є повним стиранням усіх слідів: воно відповідає описаному вище.',
    'Запити щодо доступу, виправлення, видалення, обмеження, заперечення чи перенесення даних надсилайте за контактом із розділу 1. Ми можемо перевірити особу заявника. Відповідаємо без невиправданої затримки і не пізніше 30 днів (у складних випадках строк може бути продовжено, як дозволяє закон, з повідомленням про це). Автоматичного експорту даних немає; за запитом ми надаємо наявні дані у зручному форматі. Вміст повідомлень ми надати не можемо, бо не маємо ключів для розшифрування.',
  ]],
  ['7. Постачальники та передача даних', [
    'Для роботи Сервісу використовуються сторонні постачальники, які обробляють дані від нашого імені: хостинг Render (запуск сервера; в його інфраструктурі можуть вестися власні журнали запитів, що містять IP-адреси), база даних Neon PostgreSQL або інша база даних PostgreSQL, вказана власником (зберігання всіх даних, описаних вище, у зашифрованому для повідомлень вигляді), поштовий сервіс (якщо налаштований; отримує вашу адресу email і текст службових листів), сервер STUN/TURN (розділ 2), а якщо ввімкнено — Cloudflare Turnstile. Код проєкту може зберігатися на GitHub; користувацькі дані, секрети й переписки в репозиторій не поміщаються.',
    'Серверні регіони обирає власник Сервісу; вони можуть перебувати за межами України та Європейського економічного простору (наприклад, у США). У такому разі передача відбувається на підставах, що їх забезпечують самі постачальники (зокрема стандартні договірні положення), і ми покладаємося на їхні умови обробки даних.',
    'Ми можемо розкривати дані органам влади лише на підставі законної вимоги та в обсязі, яким володіємо (метадані й технічні дані, але не вміст зашифрованих повідомлень). Дані не передаються рекламним мережам і не продаються.',
  ]],
  ['8. Ваші права', [
    'За законодавством України про захист персональних даних і, якщо воно застосовується до вас, за Регламентом ЄС 2016/679 (GDPR) ви маєте право: знати, які ваші дані обробляються, і отримати доступ до них; вимагати виправлення; вимагати видалення; обмежити обробку; заперечити проти обробки, що ґрунтується на законних інтересах; отримати свої дані у структурованому форматі; відкликати згоду (це не впливає на законність обробки до відкликання); не бути підданими рішенню, що ґрунтується лише на автоматизованій обробці, яке має для вас юридичні наслідки (таких рішень Сервіс не приймає: автоматичні обмеження антиспам-системи можна оскаржити).',
    'У застосунку ви самі можете змінити дані профілю, сховати себе з пошуку, обмежити вхідні повідомлення, налаштувати видимість статусу, завершити сеанси, увімкнути 2FA та видалити акаунт.',
    'Якщо ви вважаєте, що ваші права порушено, ви маєте право звернутися до нас, а також до наглядового органу: в Україні — Уповноваженого Верховної Ради України з прав людини, в ЄС — наглядового органу за вашим місцем проживання або роботи, а також до суду.',
  ]],
  ['9. Безпека та обмеження відповідальності', [
    'Ми застосовуємо: шифрування з’єднання (HTTPS), хешування паролів, наскрізне шифрування листування, двофакторний захист, обмеження спроб входу та CAPTCHA, захист від спаму, розмежування прав адміністрації з перевіркою на сервері та журнал дій із захистом від непомітних змін.',
    'Сервіс розміщено на безкоштовних тарифах хостингу та бази даних, які можуть не мати гарантій доступності, резервного копіювання та підтримки. Тому ми не можемо гарантувати повну безпеку даних, безперервну роботу Сервісу чи відсутність втрат даних або несанкціонованого доступу з вини третіх осіб чи постачальників. Ми не пропонуємо жодних гарантій понад ті, що прямо тут вказані.',
    'У разі інциденту з безпеки персональних даних ми повідомимо наглядовий орган і користувачів у випадках і строки, що їх вимагає закон. Жодне положення цієї політики не обмежує ваших прав, які не можуть бути обмежені законом, включно з правами споживачів і суб’єктів персональних даних, та не звільняє нас від відповідальності, від якої закон не дозволяє звільнитися.',
    "GVAM і GVC — внутрішні облікові одиниці Сервісу, а не гроші чи криптовалюта; їх не можна вивести в реальні гроші, вони не є інвестиційним продуктом, а Сервіс не гарантує жодного прибутку чи стабільності курсу. Адміністрація не може непомітно змінити баланс чи передати чужий NFT: така дія потребує окремого права, обов’язкової причини й фіксується в журналі.",
    "Електронні листи наразі не надсилаються: можливості розсилки немає, тому скидання пароля електронною поштою вимкнено. Для відновлення доступу використовується ключ відновлення, який ви створюєте в налаштуваннях.",
  ]],
  ['10. Діти', [
    'Сервіс призначений для осіб віком від 14 років. Якщо за законодавством вашої країни для згоди на обробку даних потрібен більший вік, вам потрібен дозвіл батьків або законних представників. Якщо ми дізнаємося, що акаунт створено з порушенням цих вимог, ми можемо його заблокувати та видалити.',
  ]],
  ['11. Зміни та мовні версії', [
    `Ми можемо оновлювати політику; чинна редакція завжди доступна на сторінці /privacy, про суттєві зміни ми повідомимо в застосунку. Версія ${POLICY_VERSION}, редакція від ${POLICY_DATE}.`,
    'Політика викладена українською та англійською мовами, зміст версій однаковий. У разі розбіжностей пріоритет має українська версія.',
  ]],
];

const EN = (d, m, email, operator) => [
  ['1. Who we are and what this policy covers', [
    `This policy explains how the GameVault Messenger service (the “Service”) processes users’ personal data. The data controller is ${operator ? operator : 'the owner and administrator of the Service (the person who deploys and maintains it)'}. The Service is a messenger with end-to-end encryption, a game catalog, virtual gifts and the virtual currency GameVault Coins (GVC).`,
    'The Service runs on free (or basic) plans of third-party hosting and database providers. This affects reliability and security; see sections 8 and 9.',
    email ? `Contact for personal data matters and complaints: ${email}.` : 'Contact for personal data matters and complaints: the in-app support form (menu → Support) or the Service administrator.',
  ]],
  ['2. What data we process', [
    'Account: username, display name, email, password hash (we do not store the password itself), language, role and account status, creation and last-activity dates, privacy settings; if you enable it, two-factor authentication data (TOTP secret, hashes of backup codes).',
    'Profile and social data: bio, status, profile photo, contact list, blocked users, chat folders, chat settings (archive, mute), group names and images.',
    'Messages, files, images and voice messages: stored on the server only in encrypted form (end-to-end encryption). This includes encrypted scheduled messages and reminders.',
    'Conversation metadata: sender, chat, time, sequence number and size of a message, type (content or a service action such as edit, reaction or pin), edit and deletion markers, delivery and read positions (depending on your privacy settings).',
    'Keys: public encryption keys and the key backup that your device encrypts with your passphrase before sending; the server sees only the encrypted blob.',
    'Games. The server stores players, positions, chess moves and timing, bot and coach choices, reports, automated review signals and moderator decisions. Authorized staff can review flagged games. Completed games and related cases are cleared after 30 days once any restriction has expired. The decision in the audit log follows the retention rules for that log. Your Pulse high score and training preferences are stored in your browser.',
    'Calls: call history (participants, time, voice or video, status, duration, end reason). Audio and video go directly between devices (WebRTC) and are not recorded or stored by the Service. To set up the connection a STUN server is used (by default Google’s public server, stun.l.google.com) and, if configured, a TURN server; such a server and your counterpart can see your IP address during the connection.',
    'Gifts and GVC: wallet balance, transaction history, gifts received and sent, short messages attached to gifts (these are not end-to-end encrypted).',
    'Reports and moderation: reports, explanations and conversation excerpts that you yourself chose to attach to a report (sent to the server in readable form), moderator decisions, warnings and restrictions, appeals.',
    'Technical data: IP address and device/browser type (user-agent) in login sessions; the list of known devices (device hash and label); the IP address in action-log records; anti-spam markers (event type, time and a one-way “fingerprint” of a message from which the text cannot be restored but which lets identical messages be detected); one-time email tokens. Retention periods are in section 5.',
    'On your device: a session cookie (required for sign-in, not accessible to scripts), private encryption keys and interface settings in browser storage. The Service uses no advertising or analytics cookies or trackers.',
    "GVAM, NFTs and the wallet: the GVAM balance (an internal virtual unit, not money or cryptocurrency), the history of exchanges and trades, your NFT collection and the history of its owners, marketplace listings, favourite NFTs and the collection privacy setting. The wallet PIN is stored only as a salted hash (scrypt); we do not store the PIN itself. We also keep the log of operation confirmations (without the PIN), wallet security settings (freeze, auto-lock) and a hash of the password recovery key if you created one.",
    "Marketplace usernames, appearance and verification: the history of username changes and sales, your chosen profile appearance (gift, NFT or colour), your verification status (type, who granted it and when) and verification applications.",
    "Support: support requests and their messages are stored on the server in plain (not end-to-end encrypted) form because support staff must read them. Do not send passwords, PINs or private keys there.",
    "Gift Studio (administration only): uploaded images and collection drafts. Turning your photo into an NFT picture is done locally in your browser and is not sent anywhere until you upload the result yourself. An external image generation service is connected only if an administrator configures it; if it is connected, the text description is sent to that provider.",
  ]],
  ['3. What the server can and cannot see (end-to-end encryption)', [
    'By the design of the implementation, the content of messages and files is encrypted on your device (ECDH P-256, HKDF, AES-GCM) before sending. Private decryption keys are created and kept on your devices; the server holds only public keys and encrypted data and has no keys to decrypt it. Therefore the administration cannot read your private messages and files.',
    'The server does not encrypt, and therefore can see: conversation metadata (section 2), group names and images, profile data, the texts of reports and attached excerpts, messages attached to gifts, the IP address and technical data of sessions, and service call events.',
    'Limitation: this is a web application and its code is delivered from the server. End-to-end encryption protects against reading stored data, but cannot guarantee protection if the server is compromised or the application code is tampered with. If you lose all your devices and have no key backup, old messages cannot be recovered.',
    "Exception: “@Verification” is a service bot that runs on the server. Your applications and replies in the bot chat, as well as support requests, are not end-to-end encrypted: the server and authorised staff can see them. This does not concern private chats between users.",
  ]],
  ['4. Purposes and legal bases', [
    'Providing the Service (registration, sign-in, chats, calls, gifts, wallet) — performance of the contract with you (the Terms of Use).',
    'Security, fraud and spam prevention, handling reports, keeping the action log — the legitimate interests of the controller and users in keeping the Service secure.',
    'Using your email to confirm the address and recover the password, and your consent given at registration (the checkbox in the form), — for the corresponding operations. You can withdraw consent by deleting your account or contacting us.',
    'Complying with the law and with lawful requests from authorities — legal obligation. We do not sell data and do not use it for advertising or profiling.',
  ]],
  ['5. Retention periods', [
    m ? `Encrypted messages and files (together with envelopes, pins and reminders) are kept for no longer than ${m} days from sending and are then deleted automatically by the server; the service records (metadata) about those messages are deleted with them. A user may delete a message earlier — then its encrypted content is removed immediately, while the service marker record remains until the end of that period. Temporary chats follow their own shorter period.` : 'Encrypted messages and files are kept until chat members delete them or auto-delete of temporary chats runs; no general automatic period is set in this deployment.',
    `IP addresses and user-agent in login sessions are kept for ${d} days and then replaced with the label “IP deleted” (the user-agent is removed). Sessions unused for ${d} days are deleted. IP addresses in action-log records are also kept for ${d} days and then replaced with the label “IP deleted”; the rest of the record remains.`,
    `Known devices, anti-spam markers and email tokens are kept for no longer than ${d} days (anti-spam markers are usually deleted within a day).`,
    'The log of administrative and security actions (bans, warnings, decisions on reports, role changes, GVC credits and debits, gift grants, etc.) is kept without a time limit while the Service operates. Justification: protection against abuse and insider misuse, the ability to review appeals and disputes about decisions and balances, and the impossibility of changing records unnoticed (the log is append-only and protected by a checksum chain). The log contains no message text, passwords or keys, and IP addresses disappear after ' + d + ' days. After an account is deleted, log records remain with a numeric identifier without the name and email.',
    'Account, profile, contacts and settings are kept while the account exists. Call history, gifts and GVC transactions are kept while the account exists, and after its deletion remain linked only to the numeric identifier of the anonymized account. Reports, moderation decisions and related records are kept as long as needed for review, appeals and protection against repeated violations; there is currently no automatic deletion for them.',
    'Backups and logs of providers (section 7) exist under their own rules; we do not control their retention, so deleted data may remain in them for some time.',
    "Closed support requests are deleted automatically after a period equal to the technical-data retention period stated above. The log of administrative economy actions (rate changes, balance adjustments with a reason) is kept as an immutable security log. The history of NFT trades and ownership is kept while the related record exists, to confirm ownership and resolve disputes.",
  ]],
  ['6. Account deletion and user requests', [
    'You can delete your account in Settings. This deletes: email, password, name, bio and photo, sessions and tokens, contacts and blocks, the key backup, encrypted envelopes addressed to you, your membership in groups and the “Saved” chat. The account is anonymized (the name becomes “Deleted account”).',
    'What remains: public encryption keys; encrypted messages you sent to others — until the period in section 5 ends or they are deleted; the anonymized account record with a numeric identifier; action-log records, call history, gifts and GVC transactions linked to that identifier; reports and moderation decisions. We do not claim that this is a complete erasure of every trace: it corresponds to what is described above.',
    'Send requests for access, rectification, erasure, restriction, objection or portability to the contact in section 1. We may verify the requester’s identity. We respond without undue delay and no later than 30 days (in complex cases the period may be extended as the law allows, with notice). There is no automatic data export; on request we provide the data we hold in a convenient format. We cannot provide message content because we do not have the decryption keys.',
  ]],
  ['7. Providers and data transfers', [
    'The Service relies on third-party providers that process data on our behalf: Render hosting (runs the server; its infrastructure may keep its own request logs containing IP addresses), the Neon PostgreSQL database or another PostgreSQL database designated by the owner (stores all data described above, in encrypted form for messages), an email service (if configured; receives your email address and the text of service emails), a STUN/TURN server (section 2) and, if enabled, Cloudflare Turnstile. The project’s source code may be stored on GitHub; user data, secrets and conversations are not placed in the repository.',
    'Server regions are chosen by the owner of the Service and may be outside Ukraine and the European Economic Area (for example, in the United States). In that case the transfer relies on the safeguards provided by the providers themselves (including standard contractual clauses), and we rely on their data processing terms.',
    'We may disclose data to public authorities only on a lawful request and only what we hold (metadata and technical data, but not the content of encrypted messages). Data is not shared with advertising networks and is not sold.',
  ]],
  ['8. Your rights', [
    'Under Ukrainian personal data protection law and, where it applies to you, Regulation (EU) 2016/679 (GDPR), you have the right to: know what data about you is processed and access it; request rectification; request erasure; restrict processing; object to processing based on legitimate interests; receive your data in a structured format; withdraw consent (this does not affect the lawfulness of processing before withdrawal); and not be subject to a decision based solely on automated processing that has legal effects on you (the Service makes no such decisions: automatic restrictions by the anti-spam system can be appealed).',
    'In the app you can change your profile data, hide yourself from search, restrict incoming messages, set the visibility of your status, end sessions, enable 2FA and delete your account.',
    'If you believe your rights have been violated, you may contact us and also a supervisory authority: in Ukraine, the Ukrainian Parliament Commissioner for Human Rights; in the EU, the supervisory authority of your place of residence or work; or a court.',
  ]],
  ['9. Security and limitation of liability', [
    'We apply: connection encryption (HTTPS), password hashing, end-to-end encryption of conversations, two-factor authentication, sign-in attempt limits and CAPTCHA, spam protection, separation of administrative permissions checked on the server, and an action log protected against unnoticed changes.',
    'The Service is hosted on free plans of hosting and database providers, which may have no guarantees of availability, backup or support. Therefore we cannot guarantee complete data security, uninterrupted operation of the Service, or the absence of data loss or unauthorized access caused by third parties or providers. We offer no warranties beyond those expressly stated here.',
    'In the event of a personal data security incident we will notify the supervisory authority and users in the cases and within the periods required by law. Nothing in this policy limits your rights that cannot be limited by law, including the rights of consumers and data subjects, or releases us from liability that the law does not allow us to exclude.',
    "GVAM and GVC are internal accounting units of the Service, not money or cryptocurrency; they cannot be withdrawn into real money, they are not an investment product, and the Service does not guarantee any profit or a stable rate. Administration cannot silently change a balance or move someone else’s NFT: such an action requires a separate permission, a mandatory reason and is recorded in the log.",
    "E-mails are not sent at the moment: there is no mailing capability, so password reset by e-mail is disabled. A recovery key that you create in settings is used to regain access.",
  ]],
  ['10. Children', [
    'The Service is intended for people aged 14 and over. If the law of your country requires a higher age to consent to data processing, you need the permission of a parent or legal guardian. If we learn that an account was created in breach of these requirements, we may block and delete it.',
  ]],
  ['11. Changes and language versions', [
    `We may update this policy; the current version is always available at /privacy, and we will announce material changes in the app. Version ${POLICY_VERSION}, dated ${POLICY_DATE}.`,
    'The policy is provided in Ukrainian and English and the versions have the same meaning. In case of discrepancy the Ukrainian version prevails.',
  ]],
];
