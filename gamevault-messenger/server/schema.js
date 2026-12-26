// Схема базы данных GameVault Messenger.
// SQL — общее подмножество SQLite и PostgreSQL. {ID} → автоинкрементный ключ, {BLOB} → BLOB / BYTEA.
// Даты — ISO-строки (TEXT). Новые изменения схемы добавляйте НОВЫМИ миграциями в конец списка.
//
// Важно про шифрование: сервер хранит только шифртекст (message_envelopes.envelope) и метаданные
// (кто, кому, когда). Содержимое сообщений, имена и типы файлов, реакции и ответы — внутри конвертов.

import {backfillBanDevices} from './access.js';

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
  {
    // Пятый пакет: ключ восстановления доступа (без почты), GVAM, биржа, NFT, маркетплейс, защита кошелька, Gift Studio.
    id: '005_gvam_nft_wallet_studio',
    up: [
      // --- восстановление доступа без почты
      `CREATE TABLE account_recovery_keys (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        key_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        failed_count INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT
      )`,
      // --- GVAM: отдельный баланс и неизменяемая история
      `CREATE TABLE gvam_wallets (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
        earned INTEGER NOT NULL DEFAULT 0,
        spent INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE gvam_transactions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        direction INTEGER NOT NULL,
        amount INTEGER NOT NULL CHECK (amount > 0),
        balance_after INTEGER NOT NULL,
        ref_type TEXT,
        ref_id TEXT,
        actor_id INTEGER,
        reason TEXT,
        idem_key TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_gvamtx_user ON gvam_transactions(user_id, created_at)`,
      `CREATE UNIQUE INDEX idx_gvamtx_idem ON gvam_transactions(user_id, idem_key)`,
      // --- состояние рынка GVAM (одна строка) и история курса
      `CREATE TABLE gvam_market (
        id INTEGER PRIMARY KEY,
        rate_e4 INTEGER NOT NULL,
        demand DOUBLE PRECISION NOT NULL DEFAULT 0,
        nft_flow DOUBLE PRECISION NOT NULL DEFAULT 0,
        gvc_reserve INTEGER NOT NULL DEFAULT 0,
        fees_gvc INTEGER NOT NULL DEFAULT 0,
        fees_gvam INTEGER NOT NULL DEFAULT 0,
        burned_gvam INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE gvam_rate_history (
        id {ID},
        ts TEXT NOT NULL,
        rate_e4 INTEGER NOT NULL,
        vol_buy INTEGER NOT NULL DEFAULT 0,
        vol_sell INTEGER NOT NULL DEFAULT 0,
        vol_nft INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'auto'
      )`,
      `CREATE INDEX idx_gvamrate_ts ON gvam_rate_history(ts)`,
      `CREATE TABLE gvam_exchanges (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        direction TEXT NOT NULL,
        gvam_amount INTEGER NOT NULL CHECK (gvam_amount > 0),
        gvc_gross INTEGER NOT NULL,
        fee_gvc INTEGER NOT NULL,
        gvc_net INTEGER NOT NULL,
        rate_e4 INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_gvamex_user ON gvam_exchanges(user_id, created_at)`,
      `CREATE INDEX idx_gvamex_ts ON gvam_exchanges(created_at)`,
      // --- NFT
      `CREATE TABLE nft_collections (
        id {ID},
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        supply INTEGER NOT NULL CHECK (supply > 0 AND supply <= 2000),
        minted INTEGER NOT NULL DEFAULT 0,
        base_price INTEGER NOT NULL DEFAULT 10 CHECK (base_price >= 1),
        art_kind TEXT NOT NULL DEFAULT 'glyph',
        art_glyph TEXT,
        image_id TEXT,
        config TEXT NOT NULL DEFAULT '{}',
        seed INTEGER NOT NULL DEFAULT 1,
        creator_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        published_at TEXT
      )`,
      `CREATE TABLE nft_items (
        id TEXT PRIMARY KEY,
        collection_id INTEGER NOT NULL REFERENCES nft_collections(id),
        number INTEGER NOT NULL,
        pattern_no INTEGER NOT NULL,
        rarity TEXT NOT NULL,
        attrs TEXT NOT NULL,
        owner_id INTEGER REFERENCES users(id),
        featured INTEGER NOT NULL DEFAULT 0,
        minted_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX idx_nft_coll_num ON nft_items(collection_id, number)`,
      `CREATE INDEX idx_nft_owner ON nft_items(owner_id)`,
      `CREATE TABLE nft_owner_history (
        id {ID},
        item_id TEXT NOT NULL REFERENCES nft_items(id),
        from_user INTEGER,
        to_user INTEGER,
        kind TEXT NOT NULL,
        price INTEGER,
        ref_id TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_nfthist_item ON nft_owner_history(item_id, id)`,
      `CREATE TABLE nft_listings (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES nft_items(id),
        seller_id INTEGER,
        price INTEGER NOT NULL CHECK (price >= 1),
        status TEXT NOT NULL DEFAULT 'active',
        buyer_id INTEGER,
        fee INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        closed_at TEXT
      )`,
      `CREATE UNIQUE INDEX idx_listing_active ON nft_listings(item_id) WHERE status = 'active'`,
      `CREATE INDEX idx_listing_status ON nft_listings(status, created_at)`,
      `CREATE INDEX idx_listing_item ON nft_listings(item_id, created_at)`,
      // --- защита кошелька
      `CREATE TABLE wallet_security (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        pin_hash TEXT,
        pin_set_at TEXT,
        failed_count INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        frozen INTEGER NOT NULL DEFAULT 0,
        frozen_by INTEGER,
        hold_until TEXT,
        auto_lock_min INTEGER NOT NULL DEFAULT 5,
        hide_balance INTEGER NOT NULL DEFAULT 0,
        nft_public INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE wallet_confirmations (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id INTEGER,
        op TEXT NOT NULL,
        payload TEXT NOT NULL,
        summary TEXT NOT NULL,
        rate_e4 INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        delay_until TEXT,
        expires_at TEXT NOT NULL,
        result TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      )`,
      `CREATE INDEX idx_walconf_user ON wallet_confirmations(user_id, created_at)`,
      // --- Gift Studio
      `CREATE TABLE studio_images (
        id TEXT PRIMARY KEY,
        owner_id INTEGER,
        source TEXT NOT NULL,
        mime TEXT NOT NULL,
        data {BLOB} NOT NULL,
        size INTEGER NOT NULL,
        prompt TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE image_generations (
        id {ID},
        user_id INTEGER NOT NULL,
        provider TEXT NOT NULL,
        prompt TEXT NOT NULL,
        style TEXT,
        n INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        cost_cents INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_imggen_user ON image_generations(user_id, created_at)`,
      `CREATE TABLE studio_drafts (
        id TEXT PRIMARY KEY,
        owner_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_drafts_owner ON studio_drafts(owner_id, updated_at)`,
      `ALTER TABLE gifts_catalog ADD COLUMN image_id TEXT`,
      `ALTER TABLE gifts_catalog ADD COLUMN draft INTEGER NOT NULL DEFAULT 0`,
      // --- права (владелец имеет все права всегда; администраторам по умолчанию — просмотр и NFT)
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'nft.manage' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'nft.manage')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'gvam.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'gvam.view')`,
    ],
  },
  {
    // Шестой пакет: верификация (GVVOF), юзернеймы как активы, поддержка, фон профиля.
    id: '006_verify_usernames_support',
    up: [
      `CREATE TABLE verifications (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        granted_by INTEGER,
        note TEXT,
        granted_at TEXT NOT NULL
      )`,
      `CREATE TABLE verification_requests (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by INTEGER,
        decision_note TEXT,
        created_at TEXT NOT NULL,
        decided_at TEXT
      )`,
      `CREATE INDEX idx_verreq_status ON verification_requests(status, created_at)`,
      `CREATE UNIQUE INDEX idx_verreq_pending ON verification_requests(user_id) WHERE status = 'pending'`,
      `CREATE TABLE verification_removed (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        removed_at TEXT NOT NULL
      )`,
      `ALTER TABLE reports ADD COLUMN route TEXT`,
      `ALTER TABLE users ADD COLUMN cover_json TEXT`,
      `ALTER TABLE users ADD COLUMN username_changed_at TEXT`,
      `CREATE TABLE username_history (
        id {ID},
        user_id INTEGER NOT NULL,
        username_lc TEXT NOT NULL,
        released_at TEXT NOT NULL,
        reason TEXT
      )`,
      `CREATE INDEX idx_unhist_name ON username_history(username_lc, released_at)`,
      `CREATE TABLE username_listings (
        id TEXT PRIMARY KEY,
        seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        username TEXT NOT NULL,
        username_lc TEXT NOT NULL,
        price INTEGER NOT NULL CHECK (price >= 1),
        status TEXT NOT NULL DEFAULT 'active',
        buyer_id INTEGER,
        fee INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        closed_at TEXT
      )`,
      `CREATE UNIQUE INDEX idx_unlist_active ON username_listings(username_lc) WHERE status = 'active'`,
      `CREATE INDEX idx_unlist_status ON username_listings(status, created_at)`,
      `CREATE TABLE support_threads (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        subject TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        assigned_to INTEGER,
        last_from TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT
      )`,
      `CREATE INDEX idx_supthr_user ON support_threads(user_id, updated_at)`,
      `CREATE INDEX idx_supthr_status ON support_threads(status, updated_at)`,
      `CREATE TABLE support_messages (
        id {ID},
        thread_id INTEGER NOT NULL REFERENCES support_threads(id) ON DELETE CASCADE,
        sender_id INTEGER,
        kind TEXT NOT NULL DEFAULT 'user',
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_supmsg_thr ON support_messages(thread_id, id)`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'verify.grant' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'verify.grant')`,
      `INSERT INTO role_permissions (role, perm) SELECT r.role, 'support.reply' FROM (SELECT 'administrator' AS role UNION ALL SELECT 'moderator' UNION ALL SELECT 'support') r WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role = r.role AND x.perm = 'support.reply')`,
    ],
  },
  {
    // 1.4.0: ADMIN PANEL 2.0 и CALLS 2.0. Только добавление: новых таблиц, индексов и столбцов. Существующие данные не затрагиваются.
    id: '007_event_log_alerts_calls2',
    up: [
      // Журнал системных событий (отдельная хеш-цепочка; журнал действий администраторов audit_log остаётся как был)
      `CREATE TABLE event_log (
        id {ID},
        event_id TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        type TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'info',
        user_id INTEGER,
        admin_id INTEGER,
        ip TEXT,
        device TEXT,
        result TEXT NOT NULL DEFAULT 'ok',
        code TEXT,
        summary TEXT,
        ref_id TEXT,
        prev_hash TEXT,
        hash TEXT
      )`,
      `CREATE INDEX idx_evlog_created ON event_log(created_at)`,
      `CREATE INDEX idx_evlog_type ON event_log(type, id)`,
      `CREATE INDEX idx_evlog_user ON event_log(user_id, id)`,
      `CREATE INDEX idx_evlog_level ON event_log(level, id)`,
      `CREATE INDEX idx_evlog_ip ON event_log(ip)`,
      // Контрольные точки: при очистке старых записей (защита от переполнения) цепочка продолжает проверяться
      `CREATE TABLE event_log_checkpoints (
        id {ID},
        created_at TEXT NOT NULL,
        upto_id INTEGER NOT NULL,
        last_hash TEXT,
        removed INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE admin_alerts (
        id {ID},
        dedupe TEXT NOT NULL,
        level TEXT NOT NULL,
        kind TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 1,
        acked_by INTEGER,
        acked_at TEXT
      )`,
      `CREATE INDEX idx_alerts_open ON admin_alerts(acked_at, id)`,
      `CREATE INDEX idx_alerts_dedupe ON admin_alerts(dedupe, id)`,
      `ALTER TABLE call_history ADD COLUMN connect_ms INTEGER`,
      `ALTER TABLE call_history ADD COLUMN fail_code TEXT`,
      `CREATE INDEX idx_callhist_started ON call_history(started_at)`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'logs.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'logs.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'logs.export' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'logs.export')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'monitor.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'monitor.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'alerts.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'alerts.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'alerts.manage' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'alerts.manage')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'moderator', 'alerts.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'moderator' AND perm = 'alerts.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'observer', 'stats.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'observer' AND perm = 'stats.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'observer', 'users.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'observer' AND perm = 'users.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'observer', 'reports.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'observer' AND perm = 'reports.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'observer', 'logs.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'observer' AND perm = 'logs.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'observer', 'monitor.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'observer' AND perm = 'monitor.view')`,
      `INSERT INTO role_permissions (role, perm) SELECT 'observer', 'alerts.view' WHERE EXISTS (SELECT 1 FROM role_permissions) AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'observer' AND perm = 'alerts.view')`,
    ],
  },
  {
    id: '008_games',
    up: [
      `CREATE TABLE chess_games (
        id TEXT PRIMARY KEY, mode TEXT NOT NULL, room TEXT UNIQUE,
        bot_id TEXT, coach_id TEXT, human_side TEXT, echo TEXT,
        white_id INTEGER NOT NULL REFERENCES users(id), black_id INTEGER REFERENCES users(id),
        state TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
        fen TEXT NOT NULL, moves TEXT NOT NULL DEFAULT '[]',
        white_ms INTEGER NOT NULL DEFAULT 600000, black_ms INTEGER NOT NULL DEFAULT 600000,
        updated_at TEXT NOT NULL, deadline TEXT, result TEXT, reason TEXT,
        white_invalid INTEGER NOT NULL DEFAULT 0, black_invalid INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX chess_due ON chess_games(state, deadline)`,
      `CREATE INDEX chess_white ON chess_games(white_id, updated_at)`,
      `CREATE INDEX chess_black ON chess_games(black_id, updated_at)`,
      `CREATE TABLE chess_seats (
        user_id INTEGER PRIMARY KEY REFERENCES users(id), game_id TEXT NOT NULL REFERENCES chess_games(id) ON DELETE CASCADE
      )`,
      `CREATE INDEX chess_table ON chess_seats(game_id)`,
      `CREATE TABLE chess_cases (
        id {ID}, game_id TEXT NOT NULL REFERENCES chess_games(id) ON DELETE CASCADE,
        player_id INTEGER NOT NULL REFERENCES users(id),
        signal TEXT, report TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL,
        reviewed_at TEXT, reviewer_id INTEGER REFERENCES users(id), note TEXT, restricted_until TEXT,
        UNIQUE(game_id, player_id)
      )`,
      `CREATE INDEX chess_review ON chess_cases(status, id)`,
      `CREATE INDEX chess_restrictions ON chess_cases(player_id, restricted_until)`,
      `INSERT INTO role_permissions(role, perm) SELECT role, 'games.view' FROM role_permissions
       WHERE role IN ('administrator', 'moderator') AND perm = 'reports.view'`,
      `INSERT INTO role_permissions(role, perm) SELECT role, 'games.moderate' FROM role_permissions
       WHERE role IN ('administrator', 'moderator') AND perm = 'reports.handle'`,
    ],
  },
  {
    id: '009_checkmate_arena',
    up: [
      `ALTER TABLE chess_games ADD COLUMN pace TEXT NOT NULL DEFAULT '10+0'`,
      `ALTER TABLE chess_games ADD COLUMN rated INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE chess_games ADD COLUMN rating_result TEXT`,
      `ALTER TABLE chess_games ADD COLUMN bot_due TEXT`,
      `ALTER TABLE chess_games ADD COLUMN draw_by INTEGER`,
      `CREATE INDEX chess_queue ON chess_games(state,mode,pace,rated,updated_at)`,
      `CREATE TABLE chess_ratings (
        user_id INTEGER NOT NULL REFERENCES users(id), pool TEXT NOT NULL,
        elo INTEGER NOT NULL DEFAULT 1000, wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(user_id,pool)
      )`,
      `CREATE TABLE chess_attention (
        game_id TEXT NOT NULL REFERENCES chess_games(id) ON DELETE CASCADE,
        player_id INTEGER NOT NULL REFERENCES users(id), ply INTEGER NOT NULL,
        kind TEXT NOT NULL, left_at TEXT NOT NULL, returned_at TEXT,
        PRIMARY KEY(game_id,player_id,ply)
      )`,
      `CREATE TABLE chess_reviews (
        game_id TEXT PRIMARY KEY REFERENCES chess_games(id) ON DELETE CASCADE, analysis TEXT NOT NULL
      )`,
      `CREATE TABLE chess_drills (
        user_id INTEGER NOT NULL REFERENCES users(id), drill TEXT NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, helped INTEGER NOT NULL DEFAULT 0,
        scored INTEGER NOT NULL DEFAULT 0, delta INTEGER, solved_at TEXT,
        PRIMARY KEY(user_id,drill)
      )`,
    ],
  },
  {
    id: '010_chess_fair_play',
    up: [
      `CREATE TABLE chess_fair_jobs (
        game_id TEXT PRIMARY KEY REFERENCES chess_games(id) ON DELETE CASCADE,
        started TEXT NOT NULL, white_elo INTEGER, black_elo INTEGER,
        requested INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0,
        next_at TEXT NOT NULL, lease TEXT, lease_until TEXT, failures INTEGER NOT NULL DEFAULT 0,
        samples TEXT, recheck_at TEXT
      )`,
      `CREATE INDEX chess_fair_due ON chess_fair_jobs(next_at) WHERE requested>completed`,
      `CREATE TABLE chess_fair_reports (
        id {ID}, game_id TEXT NOT NULL REFERENCES chess_games(id) ON DELETE CASCADE,
        player_id INTEGER NOT NULL REFERENCES users(id), pool TEXT NOT NULL,
        elo INTEGER, finished INTEGER NOT NULL, watched INTEGER NOT NULL,
        priority INTEGER, checked_at TEXT NOT NULL, ended_at TEXT,
        summary TEXT NOT NULL, details TEXT NOT NULL,
        UNIQUE(game_id,player_id)
      )`,
      `CREATE INDEX chess_fair_personal ON chess_fair_reports(player_id,pool,ended_at)`,
      `CREATE INDEX chess_fair_group ON chess_fair_reports(pool,elo,ended_at)`,
      `CREATE INDEX chess_fair_watch ON chess_fair_reports(watched,finished,id)`,
      `INSERT INTO chess_fair_jobs(game_id,started,requested,next_at)
        SELECT id,updated_at,version+1,updated_at FROM chess_games
        WHERE rated=1 AND black_id IS NOT NULL AND (state='active' OR (state='finished' AND result<>'*'))`,
    ],
  },
  {
    // 1.8.0: Web Push. Подписки браузеров привязаны к сессии (выход из аккаунта удаляет подписку каскадом),
    // ключи VAPID создаются сервером один раз и лежат отдельно от публичных настроек.
    id: '011_push_notifications',
    up: [
      `CREATE TABLE push_subscriptions (
        id {ID},
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id INTEGER REFERENCES sessions(id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT 'full',
        ua TEXT,
        created_at TEXT NOT NULL,
        last_ok_at TEXT,
        fails INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX idx_push_user ON push_subscriptions(user_id)`,
      `CREATE TABLE push_vapid (
        id INTEGER PRIMARY KEY,
        public_key TEXT NOT NULL,
        private_key TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
    ],
  },
  {
    // 1.8.0: рейтинг Glicko (как у chess.com). Старые рейтинги Elo сохраняются как стартовое значение, «неопределённость» RD
    // оценивается по числу сыгранных партий. Столбец elo остаётся целым отображаемым рейтингом (его читают проверки честной игры).
    id: '012_glicko_ratings',
    up: [
      `ALTER TABLE chess_ratings ADD COLUMN rating REAL`,
      `ALTER TABLE chess_ratings ADD COLUMN rd REAL NOT NULL DEFAULT 350`,
      `ALTER TABLE chess_ratings ADD COLUMN last_game_at TEXT`,
      `ALTER TABLE chess_ratings ADD COLUMN peak INTEGER`,
      `UPDATE chess_ratings SET rating = elo, peak = elo,
         rd = CASE WHEN 350 - 22 * (wins + losses + draws) < 60 THEN 60 ELSE 350 - 22 * (wins + losses + draws) END`,
    ],
  },
  {
    id: '013_operations_adam',
    up: [
      `CREATE TABLE site_control (
        id INTEGER PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'open', since_at TEXT,
        locked_by INTEGER, device_hash TEXT, recovery_hash TEXT, network_hash TEXT, agent_hash TEXT,
        policy TEXT NOT NULL DEFAULT 'freeze', sensitivity TEXT NOT NULL DEFAULT 'normal',
        revision INTEGER NOT NULL DEFAULT 0
      )`,
      'INSERT INTO site_control(id) VALUES (1)',
      'ALTER TABLE chess_games ADD COLUMN hold_until TEXT',
      'ALTER TABLE chess_games ADD COLUMN hold_reason TEXT',
      'ALTER TABLE chess_attention ADD COLUMN fullscreen_exit INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE users ADD COLUMN chess_region TEXT',
    ],
  },
  {
    id:'014_access_review',
    up:[
      'ALTER TABLE users ADD COLUMN verified_phone_tag TEXT',
      'CREATE UNIQUE INDEX users_phone_tag ON users(verified_phone_tag) WHERE verified_phone_tag IS NOT NULL',
      `CREATE TABLE access_rules (
        sanction_id INTEGER NOT NULL REFERENCES sanctions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, tag TEXT NOT NULL, until_at TEXT NOT NULL,
        PRIMARY KEY(sanction_id,kind,tag)
      )`,
      'CREATE INDEX access_lookup ON access_rules(tag,until_at)',
      `CREATE TABLE access_exceptions (
        sanction_id INTEGER NOT NULL REFERENCES sanctions(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY(sanction_id,user_id)
      )`,
      'ALTER TABLE reports ADD COLUMN linked_access INTEGER NOT NULL DEFAULT 0',
      'CREATE INDEX appeal_lookup ON reports(reporter_id,sanction_id,category,id)',
      'CREATE INDEX spam_recent ON spam_events(user_id,kind,created_at,ref)',
    ],
  },
  {
    id:'015_all_browsers',
    up:[
      'ALTER TABLE sessions ADD COLUMN device_hash TEXT',
      'ALTER TABLE access_rules ADD COLUMN owner_only INTEGER NOT NULL DEFAULT 1',
    ],
    after:backfillBanDevices,
  },
  {
    id:'016_retained_ban_devices',
    up:[],
    after:tx=>backfillBanDevices(tx,'deleted'),
  },
];
