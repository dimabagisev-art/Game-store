// Схема базы данных GameVault Messenger.
// SQL — общее подмножество SQLite и PostgreSQL. {ID} → автоинкрементный ключ, {BLOB} → BLOB / BYTEA.
// Даты — ISO-строки (TEXT). Новые изменения схемы добавляйте НОВЫМИ миграциями в конец списка.
//
// Важно про шифрование: сервер хранит только шифртекст (message_envelopes.envelope) и метаданные
// (кто, кому, когда). Содержимое сообщений, имена и типы файлов, реакции и ответы — внутри конвертов.

export const MIGRATIONS = [
  {
    id: '001_init',
    up: [
      `CREATE TABLE users (
        id {ID},
        email TEXT UNIQUE,
        username TEXT NOT NULL,
        username_lc TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'user',
        status TEXT NOT NULL DEFAULT 'active',
        email_verified_at TEXT,
        bio TEXT NOT NULL DEFAULT '',
        status_text TEXT NOT NULL DEFAULT '',
        avatar {BLOB},
        avatar_type TEXT,
        avatar_version INTEGER NOT NULL DEFAULT 0,
        presence_mode TEXT NOT NULL DEFAULT 'online',
        privacy_last_seen TEXT NOT NULL DEFAULT 'everyone',
        privacy_message TEXT NOT NULL DEFAULT 'everyone',
        privacy_receipts INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        deleted_at TEXT
      )`,
      `CREATE INDEX idx_users_status ON users(status)`,
      `CREATE INDEX idx_users_last_seen ON users(last_seen_at)`,

      `CREATE TABLE sessions (
        id {ID},
        token_hash TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        user_agent TEXT,
        ip TEXT
      )`,
      `CREATE INDEX idx_sessions_user ON sessions(user_id)`,
      `CREATE INDEX idx_sessions_expires ON sessions(expires_at)`,

      `CREATE TABLE email_tokens (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_email_tokens_user ON email_tokens(user_id, kind)`,

      // Публичные ключи шифрования. У пользователя может быть несколько (история смены ключей);
      // текущий — с is_current = 1. Приватные ключи на сервер НЕ попадают.
      `CREATE TABLE user_keys (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key_id TEXT NOT NULL,
        public_jwk TEXT NOT NULL,
        is_current INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, key_id)
      )`,

      // Резервная копия ключей: уже зашифрована паролем-фразой на устройстве, сервер видит только blob.
      `CREATE TABLE key_backups (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        blob TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      `CREATE TABLE contacts (
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        contact_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (owner_id, contact_id)
      )`,
      `CREATE INDEX idx_contacts_contact ON contacts(contact_id)`,

      `CREATE TABLE blocks (
        blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (blocker_id, blocked_id)
      )`,
      `CREATE INDEX idx_blocks_blocked ON blocks(blocked_id)`,

      `CREATE TABLE conversations (
        id {ID},
        kind TEXT NOT NULL,
        dm_key TEXT UNIQUE,
        title TEXT,
        avatar {BLOB},
        avatar_type TEXT,
        avatar_version INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        perm_send TEXT NOT NULL DEFAULT 'all',
        perm_invite TEXT NOT NULL DEFAULT 'admins',
        created_at TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        last_message_at TEXT
      )`,

      `CREATE TABLE conversation_members (
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        joined_at TEXT NOT NULL,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        delivered_seq INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (conversation_id, user_id)
      )`,
      `CREATE INDEX idx_members_user ON conversation_members(user_id)`,

      // kind: 'm' — содержимое (текст, файл…), 'c' — служебное (правка, реакция, закрепление), оба зашифрованы
      `CREATE TABLE messages (
        id {ID},
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        sender_key_id TEXT NOT NULL,
        client_mid TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'm',
        created_at TEXT NOT NULL,
        edited_at TEXT,
        rev INTEGER NOT NULL DEFAULT 0,
        deleted_at TEXT,
        UNIQUE (conversation_id, seq),
        UNIQUE (conversation_id, client_mid)
      )`,
      `CREATE INDEX idx_messages_conv_seq ON messages(conversation_id, seq)`,

      `CREATE TABLE message_envelopes (
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipient_key_id TEXT NOT NULL,
        envelope TEXT NOT NULL,
        PRIMARY KEY (message_id, recipient_id)
      )`,
      `CREATE INDEX idx_envelopes_recipient ON message_envelopes(recipient_id)`,

      `CREATE TABLE conversation_pins (
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (conversation_id, message_id)
      )`,

      // Файлы хранятся в зашифрованном виде (ключ — внутри E2EE-сообщения, сервер его не знает)
      `CREATE TABLE blobs (
        id TEXT PRIMARY KEY,
        owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        size INTEGER NOT NULL,
        data {BLOB} NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_blobs_conv ON blobs(conversation_id)`,
      `CREATE INDEX idx_blobs_owner ON blobs(owner_id)`,

      `CREATE TABLE reports (
        id {ID},
        reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reported_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        conversation_id INTEGER,
        reason TEXT NOT NULL,
        details TEXT,
        excerpt TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        resolution_note TEXT,
        resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      )`,
      `CREATE INDEX idx_reports_status ON reports(status, created_at)`,

      `CREATE TABLE audit_log (
        id {ID},
        created_at TEXT NOT NULL,
        actor_id INTEGER,
        event TEXT NOT NULL,
        target TEXT,
        ip TEXT,
        meta TEXT
      )`,
      `CREATE INDEX idx_audit_created ON audit_log(created_at)`,

      `CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ],
  },
  {
    // Второй пакет функций: роли и права, наказания, новости, обращения, 2FA, папки, отложенные сообщения и т.д.
    id: '002_features',
    up: [
      // --- пользователи
      `ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'ru'`,
      `ALTER TABLE users ADD COLUMN hidden_from_search INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE users ADD COLUMN privacy_profile TEXT NOT NULL DEFAULT 'everyone'`,
      `ALTER TABLE users ADD COLUMN ghost_mode INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE users ADD COLUMN ghost_prev TEXT`,
      `ALTER TABLE users ADD COLUMN status_emoji TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN totp_secret TEXT`,
      `ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0`,
      `UPDATE users SET role = 'administrator' WHERE role = 'admin'`,
      `UPDATE users SET role = 'owner' WHERE id = (SELECT MIN(id) FROM users WHERE role = 'administrator')
         AND NOT EXISTS (SELECT 1 FROM (SELECT id FROM users WHERE role = 'owner') o)`,

      // --- беседы / участники / сообщения
      `ALTER TABLE conversations ADD COLUMN ttl_seconds INTEGER`,
      `ALTER TABLE conversation_members ADD COLUMN theme TEXT`,

      // --- права ролей (редактирует только владелец)
      `CREATE TABLE role_permissions (
        role TEXT NOT NULL,
        perm TEXT NOT NULL,
        PRIMARY KEY (role, perm)
      )`,

      // --- наказания: kind = ban | mute | warn | spam. expires_at NULL = бессрочно (для warn — не действует).
      `CREATE TABLE sanctions (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        reason TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_at TEXT,
        revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        revoke_reason TEXT,
        report_id INTEGER
      )`,
      `CREATE INDEX idx_sanctions_user ON sanctions(user_id, kind)`,

      // --- обращения и жалобы: расширение таблицы reports
      `ALTER TABLE reports ADD COLUMN category TEXT NOT NULL DEFAULT 'other'`,
      `ALTER TABLE reports ADD COLUMN assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL`,
      `ALTER TABLE reports ADD COLUMN sanction_id INTEGER`,
      `ALTER TABLE reports ADD COLUMN updated_at TEXT`,
      `UPDATE reports SET status = 'new' WHERE status = 'open'`,
      `UPDATE reports SET category = reason WHERE reason IN ('spam','abuse','fraud')`,
      `CREATE TABLE report_events (
        id {ID},
        report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
        actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_report_events ON report_events(report_id, created_at)`,

      // --- личные уведомления (важные объявления, смена устройства, наказания…)
      `CREATE TABLE notices (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        data TEXT,
        created_at TEXT NOT NULL,
        read_at TEXT
      )`,
      `CREATE INDEX idx_notices_user ON notices(user_id, read_at)`,

      // --- новости
      `CREATE TABLE news_posts (
        id {ID},
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'news',
        status TEXT NOT NULL DEFAULT 'draft',
        pinned INTEGER NOT NULL DEFAULT 0,
        important INTEGER NOT NULL DEFAULT 0,
        image {BLOB},
        image_type TEXT,
        publish_at TEXT,
        notified_at TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_news_pub ON news_posts(status, publish_at)`,
      `CREATE TABLE news_reads (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        post_id INTEGER NOT NULL REFERENCES news_posts(id) ON DELETE CASCADE,
        read_at TEXT NOT NULL,
        PRIMARY KEY (user_id, post_id)
      )`,

      // --- антиспам: только метаданные (тип, отпечаток, время). Содержимое сообщений серверу недоступно.
      `CREATE TABLE spam_events (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        fp TEXT,
        ref INTEGER,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_spam_user ON spam_events(user_id, kind, created_at)`,

      // --- отложенные сообщения (конверты зашифрованы на устройстве отправителя заранее)
      `CREATE TABLE scheduled_messages (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        client_mid TEXT NOT NULL,
        sender_key_id TEXT NOT NULL,
        envelopes TEXT NOT NULL,
        send_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        error TEXT,
        created_at TEXT NOT NULL,
        sent_at TEXT
      )`,
      `CREATE INDEX idx_sched_due ON scheduled_messages(status, send_at)`,

      // --- напоминания: хранятся только идентификаторы, текст сообщения серверу не передаётся
      `CREATE TABLE reminders (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        remind_at TEXT NOT NULL,
        fired_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_reminders_due ON reminders(fired_at, remind_at)`,

      // --- папки чатов
      `CREATE TABLE chat_folders (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_folders_user ON chat_folders(user_id)`,
      `CREATE TABLE folder_chats (
        folder_id INTEGER NOT NULL REFERENCES chat_folders(id) ON DELETE CASCADE,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        PRIMARY KEY (folder_id, conversation_id)
      )`,

      // --- устройства и 2FA
      `CREATE TABLE known_devices (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_hash TEXT NOT NULL,
        label TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        PRIMARY KEY (user_id, device_hash)
      )`,
      `CREATE TABLE recovery_codes (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_hash TEXT NOT NULL,
        used_at TEXT
      )`,
      `CREATE INDEX idx_recovery_user ON recovery_codes(user_id)`,

      // --- журнал: старые/новые значения, причина, хеш-цепочка (защита от незаметной правки)
      `ALTER TABLE audit_log ADD COLUMN old_value TEXT`,
      `ALTER TABLE audit_log ADD COLUMN new_value TEXT`,
      `ALTER TABLE audit_log ADD COLUMN reason TEXT`,
      `ALTER TABLE audit_log ADD COLUMN prev_hash TEXT`,
      `ALTER TABLE audit_log ADD COLUMN hash TEXT`,
    ],
  },
  {
    // Третий пакет: серверное состояние звонков, история звонков, экономика GameVault Coins (GVC) и подарки.
    id: '003_calls_gifts_economy',
    up: [
      // --- история звонков (только метаданные, без содержимого)
      `CREATE TABLE call_history (
        id {ID},
        cid TEXT NOT NULL UNIQUE,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        caller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        callee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'voice',
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        answered_at TEXT,
        ended_at TEXT NOT NULL,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        end_reason TEXT
      )`,
      `CREATE INDEX idx_calls_conv ON call_history(conversation_id, started_at)`,
      `CREATE INDEX idx_calls_caller ON call_history(caller_id)`,
      `CREATE INDEX idx_calls_callee ON call_history(callee_id)`,

      // --- экономика: виртуальная валюта, не деньги. Баланс считается только на сервере.
      `CREATE TABLE user_wallets (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
        total_earned INTEGER NOT NULL DEFAULT 0,
        total_spent INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE economy_transactions (
        id {ID},
        uid TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        amount INTEGER NOT NULL CHECK (amount > 0),
        direction INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        reason TEXT,
        ref_type TEXT,
        ref_id TEXT,
        idem_key TEXT,
        actor_id INTEGER,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_tx_user ON economy_transactions(user_id, id)`,
      `CREATE UNIQUE INDEX idx_tx_idem ON economy_transactions(user_id, idem_key)`,
      `CREATE INDEX idx_tx_ref ON economy_transactions(ref_type, ref_id)`,
      `CREATE TABLE economy_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      // --- подарки
      `CREATE TABLE gifts_catalog (
        id {ID},
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        rarity TEXT NOT NULL DEFAULT 'common',
        category TEXT NOT NULL DEFAULT 'regular',
        price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
        art TEXT,
        anim TEXT NOT NULL DEFAULT 'pop',
        image {BLOB},
        image_type TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        admin_only INTEGER NOT NULL DEFAULT 0,
        transferable INTEGER NOT NULL DEFAULT 1,
        stock_limit INTEGER,
        sold_count INTEGER NOT NULL DEFAULT 0,
        available_from TEXT,
        available_until TEXT,
        sort INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE user_gifts (
        id {ID},
        gift_id INTEGER NOT NULL REFERENCES gifts_catalog(id),
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sender_id INTEGER,
        message TEXT,
        source TEXT NOT NULL DEFAULT 'send',
        price_paid INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        seen INTEGER NOT NULL DEFAULT 0,
        received_at TEXT NOT NULL,
        revoked_at TEXT
      )`,
      `CREATE INDEX idx_ug_owner ON user_gifts(owner_id, revoked_at)`,
      `CREATE INDEX idx_ug_gift ON user_gifts(gift_id)`,
      `CREATE TABLE gift_transfers (
        id {ID},
        user_gift_id INTEGER NOT NULL REFERENCES user_gifts(id) ON DELETE CASCADE,
        gift_id INTEGER NOT NULL,
        from_id INTEGER,
        to_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        message TEXT,
        price INTEGER NOT NULL DEFAULT 0,
        conversation_id INTEGER,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_gt_to ON gift_transfers(to_id, id)`,
      `CREATE INDEX idx_gt_from ON gift_transfers(from_id, id)`,
      `CREATE INDEX idx_gt_ug ON gift_transfers(user_gift_id)`,

      // --- права для существующих установок (в свежей установке права выставит ensureDefaults)
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'gifts.manage' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'gifts.manage')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'economy.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'economy.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'economy.adjust' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'economy.adjust')`,
    ],
  },
  {
    // Четвёртый пакет: версия хеш-цепочки журнала. Версия 2 не включает IP в хеш, поэтому IP можно удалить через 90 дней, не ломая проверку целостности.
    id: '004_audit_hash_v',
    up: [
      `ALTER TABLE audit_log ADD COLUMN hash_v INTEGER NOT NULL DEFAULT 1`,
    ],
  },
];
