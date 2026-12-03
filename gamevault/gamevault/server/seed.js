import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { GENRES } from './schema.js';
import { nowIso, normSearch, uniqueSlug } from './util.js';

const DEMO_NOTE = '\n\nЭто демонстрационная запись для проверки сайта. Игры не существует — удалите её в админ-панели, когда добавите настоящие.';

const L = {
  steam: 'https://store.steampowered.com/',
  gog: 'https://www.gog.com/',
  epic: 'https://store.epicgames.com/',
  itch: 'https://itch.io/',
};

const REQ_LOW = { os: 'Windows 10 64-bit', cpu: 'Intel Core i5-4460 / AMD FX-6300', ram: '8 ГБ', gpu: 'GTX 960 / RX 470', storage: '30 ГБ' };
const REQ_REC = { os: 'Windows 11 64-bit', cpu: 'Intel Core i7-8700 / Ryzen 5 3600', ram: '16 ГБ', gpu: 'RTX 2060 / RX 5700', storage: '30 ГБ на SSD', notes: 'Рекомендуется SSD' };

const DEMO_GAMES = [
  {
    title: 'Лунный садовник', developer: 'Северное Сияние Студия', release: '2026-10-14', genres: ['casual', 'simulation', 'indie'],
    short: 'Уютный симулятор сада на заброшенной лунной станции: выращивайте растения и восстанавливайте шлюзы.',
    desc: 'Вы — последний садовник лунной станции «Селена». Разбивайте теплицы, скрещивайте редкие растения и постепенно возвращайте станции жизнь. Игра без спешки: нет таймеров и штрафов, только спокойный ритм, музыка и интересные находки в отсеках станции.\n\nВ игре более 80 растений, система погоды в теплицах и кооперативный режим для двоих.',
    links: [['steam', L.steam], ['itch', L.itch]], plat: [1, 1, 1], safety: ['verified', null], req: [REQ_LOW, REQ_REC],
  },
  {
    title: 'Ashen Meridian', developer: 'Tidebreak Games', release: '2026-09-02', genres: ['rpg', 'open-world', 'story'],
    short: 'Сюжетная RPG в мире, где солнце погасло, а города держатся на последних кострах.',
    desc: 'Исследуйте мёртвые земли, заключайте союзы с кланами хранителей огня и решайте, кто выживет зимой, которая не заканчивается. Боевая система с тактической паузой, разветвлённые диалоги и более 40 часов основной истории.\n\nВаши решения влияют на судьбу городов, а спутники могут уйти, если вы нарушите их принципы.',
    links: [['steam', L.steam], ['gog', L.gog], ['epic', L.epic]], plat: [1, 0, 0], safety: ['verified', null], req: [REQ_LOW, REQ_REC],
  },
  {
    title: 'Квантовый курьер', developer: 'Lambda Pixel', release: '2026-06-20', genres: ['action', 'platformer', 'indie'],
    short: 'Быстрый платформер о курьере, который доставляет посылки между параллельными реальностями.',
    desc: 'Прыгайте, скользите и меняйте реальности на лету: одна и та же комната в разных измерениях выглядит совершенно по-разному. 60 уровней, режим скоростного прохождения и редактор уровней с обменом через сообщество.',
    links: [['itch', L.itch], ['steam', L.steam]], plat: [1, 1, 1], safety: ['verified', null], req: [REQ_LOW, REQ_REC],
  },
  {
    title: 'Frostline Outpost', developer: 'Polar Bytes', release: '2025-12-05', genres: ['survival', 'strategy', 'coop'],
    short: 'Выживание и градостроительство на ледяной планете. Постройте базу и переживайте метели вместе с друзьями.',
    desc: 'Стройте жилые модули, налаживайте добычу тепла и отправляйте экспедиции за ресурсами. Каждая метель — проверка того, насколько продуманной получилась ваша база. До четырёх игроков в кооперативе, мод-поддержка и ежедневные испытания.',
    links: [['steam', L.steam], ['epic', L.epic]], plat: [1, 0, 1], safety: ['unchecked', null], req: [REQ_LOW, REQ_REC],
  },
  {
    title: 'Dust & Diesel', developer: 'Redline Foundry', release: '2025-08-15', genres: ['racing', 'open-world'],
    short: 'Гонки по пустынным трассам на самодельных машинах с полной настройкой каждой детали.',
    desc: 'Соберите машину из металлолома, прокачайте двигатель и отправляйтесь на гонки по бескрайним пустошам. Реалистичная модель управления, динамическая погода и ночные заезды с полицией пустыни.\n\nПоддерживаются руль и педали, есть режим фоторежима и реплеев.',
    links: [['steam', L.steam], ['gog', L.gog]], plat: [1, 0, 0], safety: ['verified', null], req: [REQ_LOW, REQ_REC],
  },
  {
    title: 'Сквозь туман', developer: 'Студия «Вересковая пустошь»', release: '2025-10-31', genres: ['horror', 'adventure', 'story'],
    short: 'Атмосферный хоррор: деревня, туман и звуки, которые не должны здесь звучать.',
    desc: 'Вы приезжаете в деревню за наследством и узнаёте, что за туманом живёт нечто, что реагирует на звук. Нет оружия — только фонарь, наушники и внимательность. Историю можно пройти за 5–6 часов, но концовок несколько.',
    links: [['steam', L.steam], ['itch', L.itch]], plat: [1, 0, 0], safety: ['warning', 'Пример метки: у проекта нет официальной страницы, ссылки не подтверждены разработчиком.'], req: [REQ_LOW, REQ_REC],
  },
  {
    title: 'Pixel Tavern Tycoon', developer: 'Tidebreak Games', release: '2024-11-22', genres: ['simulation', 'casual', 'strategy'],
    short: 'Управляйте фэнтезийной таверной: нанимайте поваров, варите эль и принимайте странных гостей.',
    desc: 'Превратите захудалый трактир в легендарную таверну. Развивайте меню, украшайте зал и угождайте гостям — от гномов-шахтёров до драконов в человеческом облике. Более 200 рецептов и сезонные события.',
    links: [['steam', L.steam], ['itch', L.itch], ['gog', L.gog]], plat: [1, 1, 0], safety: ['verified', null], req: [REQ_LOW, REQ_REC],
  },
  {
    title: 'Starlit Drift', developer: 'Lambda Pixel', release: '2024-05-17', genres: ['roguelike', 'shooter', 'action'],
    short: 'Динамичный космический roguelike: каждый вылет — новый корабль, новые улучшения и новый шанс не взорваться.',
    desc: 'Пилотируйте корабль через процедурно создаваемые сектора, собирайте модули и сражайтесь с боссами-гигантами. Забеги по 20–30 минут, десятки модулей и общий недельный рейтинг игроков.',
    links: [['steam', L.steam], ['epic', L.epic]], plat: [1, 1, 1], safety: ['verified', null], req: [REQ_LOW, REQ_REC],
  },
];

const DEMO_NEWS = [
  {
    title: 'Добро пожаловать в GameVault: что здесь можно найти',
    summary: 'Коротко о том, как устроен каталог, зачем нужны метки проверки и как издания публикуют новости.',
    body: 'GameVault — каталог игр для ПК с системными требованиями, отзывами и ссылками на легальные магазины.\n\n## Каталог\n\nИспользуйте поиск и фильтры по жанрам, платформам, магазинам и рейтингу. На странице игры вы увидите обложку, скриншоты, описание, требования к железу и кнопки перехода в официальные магазины.\n\n## Метки проверки\n\n- «Проверено» — модератор убедился, что ссылки ведут на официальные магазины или сайт разработчика;\n- «Не проверено» — запись ещё ждёт проверки;\n- «Внимание» — есть вопросы к источнику, причина указана на странице игры.\n\n## Новости\n\nПубликовать новости могут подтверждённые издания. Если вы представляете СМИ — зарегистрируйтесь как издание, и после проверки заявки вам откроется редактор.',
    game: null,
  },
  {
    title: 'Демо: «Лунный садовник» получил обновление с кооперативом',
    summary: 'Демонстрационная новость, показывающая, как выглядит публикация, привязанная к игре из каталога.',
    body: 'Это демонстрационная новость. Она нужна, чтобы вы увидели, как публикации связываются с играми каталога.\n\nЕсли новость привязана к игре, на странице игры появляется блок «Новости об игре», а в самой новости — ссылка на карточку игры. Удалите эту публикацию в админ-панели, когда начнёте добавлять реальные материалы.',
    game: 'Лунный садовник',
  },
  {
    title: 'Как мы проверяем ссылки на магазины',
    summary: 'Объясняем, почему в каталоге нет прямых загрузок и какие домены считаются разрешёнными.',
    body: 'GameVault не хранит и не раздаёт файлы игр. Мы публикуем только ссылки на официальные источники: Steam, GOG, Epic Games Store, itch.io и другие магазины.\n\n## Что проверяется\n\n- домен ссылки совпадает с выбранным магазином;\n- ссылка начинается с https;\n- страница относится именно к этой игре.\n\nЕсли вы заметили неверную ссылку — сообщите администрации, мы исправим её как можно быстрее.',
    game: null,
  },
];

export async function seed(db, cfg) {
  // Жанры (добавляем недостающие)
  for (const [slug, name] of GENRES) {
    const ex = await db.get('SELECT id FROM genres WHERE slug = ?', [slug]);
    if (!ex) await db.run('INSERT INTO genres (slug, name) VALUES (?, ?)', [slug, name]);
  }

  const admin = await ensureAdmin(db, cfg);

  if (cfg.seedDemo) {
    const count = (await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM games')).n;
    if (count === 0) await seedDemo(db, admin);
  }
}

async function ensureAdmin(db, cfg) {
  if (cfg.adminEmail && cfg.adminPassword) {
    const ex = await db.get('SELECT id, role FROM users WHERE email = ?', [cfg.adminEmail]);
    if (ex) {
      if (ex.role !== 'admin') await db.run(`UPDATE users SET role = 'admin', status = 'active' WHERE id = ?`, [ex.id]);
      return ex.id;
    }
    const name = (await db.get('SELECT id FROM users WHERE username_lc = ?', [cfg.adminUsername.toLowerCase()]))
      ? `${cfg.adminUsername}_${crypto.randomBytes(2).toString('hex')}`
      : cfg.adminUsername;
    const row = await db.get(
      `INSERT INTO users (username, username_lc, email, password_hash, role, status, created_at)
       VALUES (?, ?, ?, ?, 'admin', 'active', ?) RETURNING id`,
      [name, name.toLowerCase(), cfg.adminEmail, await bcrypt.hash(cfg.adminPassword, 10), nowIso()]
    );
    console.log(`[seed] создан администратор: ${cfg.adminEmail}`);
    return row.id;
  }

  const existing = await db.get(`SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`);
  if (existing) return existing.id;

  if (cfg.isProd) {
    console.warn('[seed] ВНИМАНИЕ: администратора нет. Задайте ADMIN_EMAIL и ADMIN_PASSWORD в переменных окружения и перезапустите сервис.');
    return null;
  }
  const password = crypto.randomBytes(9).toString('base64url');
  const row = await db.get(
    `INSERT INTO users (username, username_lc, email, password_hash, role, status, created_at)
     VALUES ('admin', 'admin', 'admin@gamevault.local', ?, 'admin', 'active', ?) RETURNING id`,
    [await bcrypt.hash(password, 10), nowIso()]
  );
  console.log(`[seed] Локальный администратор создан → логин: admin@gamevault.local  пароль: ${password}`);
  return row.id;
}

async function seedDemo(db, adminId) {
  const genreRows = await db.all('SELECT id, slug FROM genres');
  const gid = new Map(genreRows.map((g) => [g.slug, g.id]));
  const bySlug = new Map();
  let day = 0;

  for (const g of DEMO_GAMES) {
    const slug = await uniqueSlug(db, 'games', g.title);
    const now = new Date(Date.now() - day++ * 3600_000).toISOString();
    const shots = [1, 2, 3].map((n) => `/art/game/${slug}/shot/${n}.svg`);
    const short = g.short;
    const row = await db.get(
      `INSERT INTO games (slug, title, title_lc, developer, publisher_name, release_date, release_year, short_desc, description,
                          cover_url, screenshots, sysreq_min, sysreq_rec, on_windows, on_mac, on_linux,
                          safety_status, safety_note, safety_checked_at, search_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [
        slug, g.title, normSearch(g.title), g.developer, g.developer, g.release, Number(g.release.slice(0, 4)), short, g.desc + DEMO_NOTE,
        JSON.stringify(shots), JSON.stringify(g.req[0]), JSON.stringify(g.req[1]), g.plat[0], g.plat[1], g.plat[2],
        g.safety[0], g.safety[1], g.safety[0] === 'unchecked' ? null : now, normSearch(`${g.title} ${g.developer} ${g.developer} ${short}`), now, now,
      ]
    );
    for (const s of g.genres) await db.run('INSERT INTO game_genres (game_id, genre_id) VALUES (?, ?)', [row.id, gid.get(s)]);
    let i = 0;
    for (const [store, url] of g.links) await db.run('INSERT INTO game_links (game_id, store, url, sort_order) VALUES (?, ?, ?, ?)', [row.id, store, url, i++]);
    bySlug.set(g.title, row.id);
  }

  let n = 0;
  for (const item of DEMO_NEWS) {
    const slug = await uniqueSlug(db, 'news', item.title);
    const when = new Date(Date.now() - n++ * 6 * 3600_000).toISOString();
    await db.run(
      `INSERT INTO news (slug, title, summary, body, game_id, author_id, publisher_id, status, search_text, created_at, updated_at, published_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 'published', ?, ?, ?, ?)`,
      [slug, item.title, item.summary, item.body, item.game ? bySlug.get(item.game) : null, adminId, normSearch(`${item.title} ${item.summary}`), when, when, when]
    );
  }
  console.log('[seed] добавлены демонстрационные игры и новости (отключить: SEED_DEMO=false)');
}
