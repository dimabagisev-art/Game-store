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
];
