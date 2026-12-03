// Схема базы данных. Пишем SQL в общем подмножестве SQLite и PostgreSQL.
// {ID} заменяется на автоинкрементный первичный ключ нужного диалекта.
// Даты храним как ISO-строки (TEXT) — одинаково работает в обеих базах.
// Новые изменения схемы добавляйте НОВЫМИ миграциями в конец списка, старые не редактируйте.

export const MIGRATIONS = [
  {
    id: '001_init',
    up: [
      `CREATE TABLE users (
        id {ID},
        username TEXT NOT NULL,
        username_lc TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        last_login_at TEXT
      )`,
      `CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_sessions_user ON sessions(user_id)`,
      `CREATE INDEX idx_sessions_expires ON sessions(expires_at)`,

      `CREATE TABLE publishers (
        id {ID},
        user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        outlet_name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        website TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        reject_reason TEXT,
        created_at TEXT NOT NULL,
        reviewed_at TEXT
      )`,

      `CREATE TABLE genres (
        id {ID},
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL
      )`,

      `CREATE TABLE games (
        id {ID},
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        title_lc TEXT NOT NULL,
        developer TEXT NOT NULL,
        publisher_name TEXT,
        release_date TEXT,
        release_year INTEGER,
        short_desc TEXT NOT NULL,
        description TEXT NOT NULL,
        cover_url TEXT,
        screenshots TEXT NOT NULL DEFAULT '[]',
        sysreq_min TEXT NOT NULL DEFAULT '{}',
        sysreq_rec TEXT NOT NULL DEFAULT '{}',
        on_windows INTEGER NOT NULL DEFAULT 1,
        on_mac INTEGER NOT NULL DEFAULT 0,
        on_linux INTEGER NOT NULL DEFAULT 0,
        safety_status TEXT NOT NULL DEFAULT 'unchecked',
        safety_note TEXT,
        safety_checked_at TEXT,
        search_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_games_release ON games(release_date)`,
      `CREATE INDEX idx_games_year ON games(release_year)`,

      `CREATE TABLE game_genres (
        game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
        PRIMARY KEY (game_id, genre_id)
      )`,
      `CREATE INDEX idx_game_genres_genre ON game_genres(genre_id)`,

      `CREATE TABLE game_links (
        id {ID},
        game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        store TEXT NOT NULL,
        url TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX idx_game_links_game ON game_links(game_id)`,

      `CREATE TABLE reviews (
        id {ID},
        game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        rating INTEGER NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (game_id, user_id)
      )`,
      `CREATE INDEX idx_reviews_game ON reviews(game_id)`,
      `CREATE INDEX idx_reviews_user ON reviews(user_id)`,

      `CREATE TABLE news (
        id {ID},
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        body TEXT NOT NULL,
        cover_url TEXT,
        source_url TEXT,
        game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        publisher_id INTEGER REFERENCES publishers(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        search_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        published_at TEXT
      )`,
      `CREATE INDEX idx_news_pub ON news(status, published_at)`,
      `CREATE INDEX idx_news_game ON news(game_id)`,
      `CREATE INDEX idx_news_author ON news(author_id)`,
    ],
  },
];

export const GENRES = [
  ['action', 'Экшен'],
  ['adventure', 'Приключения'],
  ['rpg', 'RPG'],
  ['strategy', 'Стратегии'],
  ['simulation', 'Симуляторы'],
  ['sports', 'Спорт'],
  ['racing', 'Гонки'],
  ['shooter', 'Шутеры'],
  ['horror', 'Хоррор'],
  ['puzzle', 'Головоломки'],
  ['platformer', 'Платформеры'],
  ['indie', 'Инди'],
  ['mmo', 'MMO'],
  ['survival', 'Выживание'],
  ['fighting', 'Файтинги'],
  ['roguelike', 'Roguelike'],
  ['casual', 'Казуальные'],
  ['story', 'Сюжетные'],
  ['open-world', 'Открытый мир'],
  ['coop', 'Кооператив'],
];

// Магазины и официальные сайты: ключ -> название и разрешённые домены.
// Ссылку «Steam» нельзя добавить с чужого домена — это защита от фишинга и подмены.
export const STORES = {
  steam: { label: 'Steam', hosts: ['store.steampowered.com'] },
  gog: { label: 'GOG', hosts: ['www.gog.com', 'gog.com'] },
  epic: { label: 'Epic Games Store', hosts: ['store.epicgames.com'] },
  itch: { label: 'itch.io', hosts: ['itch.io', '*.itch.io'] },
  humble: { label: 'Humble Store', hosts: ['www.humblebundle.com', 'humblebundle.com'] },
  ubisoft: { label: 'Ubisoft Store', hosts: ['store.ubisoft.com'] },
  ea: { label: 'EA', hosts: ['www.ea.com', 'ea.com'] },
  battlenet: { label: 'Battle.net', hosts: ['shop.battle.net', 'www.blizzard.com', 'battle.net', 'www.battle.net'] },
  msstore: { label: 'Microsoft Store', hosts: ['apps.microsoft.com', 'www.xbox.com'] },
  official: { label: 'Официальный сайт', hosts: ['*'] },
};
