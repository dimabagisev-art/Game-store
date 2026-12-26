import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from './schema.js';

/**
 * Тонкий слой над двумя базами данных с одинаковым интерфейсом:
 *   - SQLite (встроенный node:sqlite) — для локальной разработки;
 *   - PostgreSQL (пакет pg) — для продакшена (Render и др.).
 *
 * SQL пишем с плейсхолдерами "?" — для PostgreSQL они автоматически превращаются в $1, $2, ...
 *   db.all(sql, params)  -> массив строк
 *   db.get(sql, params)  -> строка или null
 *   db.run(sql, params)  -> { changes }
 *   db.tx(async (t) => { ... t.get / t.all / t.run ... })  -> транзакция
 */

export async function openDb(cfg) {
  let db;
  if (cfg.pgliteInstance) db = makePg(pgliteDriver(cfg.pgliteInstance));
  else if (cfg.databaseUrl) db = makePg(await pgDriver(cfg.databaseUrl, cfg.databaseSsl));
  else db = await openSqlite(cfg.sqlitePath);
  await migrate(db);
  return db;
}

// ---------- SQLite ----------
async function openSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  const cache = new Map();
  const prep = (sql) => {
    let s = cache.get(sql);
    if (!s) {
      if (cache.size > 300) cache.clear();
      s = raw.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  const norm = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const sync = {
    all: (sql, p = []) => prep(sql).all(...norm(p)),
    get: (sql, p = []) => prep(sql).get(...norm(p)) ?? null,
    run: (sql, p = []) => ({ changes: Number(prep(sql).run(...norm(p)).changes) }),
  };

  // node:sqlite синхронный, поэтому транзакции с await внутри надо «сериализовать»:
  // пока идёт транзакция, остальные запросы ждут её окончания.
  let active = null;
  const waitIdle = async () => {
    while (active) {
      try { await active; } catch { /* ошибку транзакции обработает её владелец */ }
    }
  };
  const guarded = (fn) => async (sql, p) => {
    await waitIdle();
    return fn(sql, p);
  };

  return {
    kind: 'sqlite',
    all: guarded(sync.all),
    get: guarded(sync.get),
    run: guarded(sync.run),
    async tx(fn) {
      await waitIdle();
      let done;
      active = new Promise((r) => (done = r));
      try {
        raw.exec('BEGIN IMMEDIATE');
        const t = {
          all: async (s, p) => sync.all(s, p),
          get: async (s, p) => sync.get(s, p),
          run: async (s, p) => sync.run(s, p),
        };
        const result = await fn(t);
        raw.exec('COMMIT');
        return result;
      } catch (e) {
        try { raw.exec('ROLLBACK'); } catch { /* уже откатилось */ }
        throw e;
      } finally {
        active = null;
        done();
      }
    },
    async close() { raw.close(); },
  };
}

// ---------- PostgreSQL ----------
async function pgDriver(databaseUrl, sslSetting) {
  const { default: pg } = await import('pg');
  const url = new URL(databaseUrl);
  const host = url.hostname;
  // sslmode из строки подключения убираем и управляем SSL сами (иначе разные версии pg ведут себя по-разному)
  url.searchParams.delete('sslmode');
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  // Внутренние адреса Render (dpg-xxxx-a) не содержат точки и не требуют SSL; внешние — требуют.
  const useSsl = sslSetting ?? (!isLocal && host.includes('.'));
  const pool = new pg.Pool({
    connectionString: url.toString(),
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });
  pool.on('error', (e) => console.error('[pg] ошибка соединения в пуле:', e.message));
  return {
    query: (text, params) => pool.query(text, params),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await fn(client);
        await client.query('COMMIT');
        return r;
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

// Драйвер для PGlite (PostgreSQL в WebAssembly) — используется только в тестах.
export function pgliteDriver(pgl) {
  return {
    query: (text, params) => pgl.query(text, params),
    transaction: (fn) => pgl.transaction((tx) => fn(tx)),
    close: () => pgl.close(),
  };
}

function makePg(driver) {
  const convert = (sql) => {
    let i = 0;
    return sql.replace(/\?/g, () => `$${++i}`);
  };
  const norm = (p = []) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const wrap = (runner) => {
    const q = (sql, p) => runner.query(convert(sql), norm(p));
    return {
      all: async (sql, p) => (await q(sql, p)).rows,
      get: async (sql, p) => (await q(sql, p)).rows[0] ?? null,
      run: async (sql, p) => {
        const r = await q(sql, p);
        return { changes: r.rowCount ?? r.affectedRows ?? 0 };
      },
    };
  };
  return {
    kind: 'pg',
    ...wrap(driver),
    tx: (fn) => driver.transaction((client) => fn(wrap(client))),
    close: () => driver.close(),
  };
}

// ---------- Миграции ----------
async function migrate(db) {
  await db.run('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set((await db.all('SELECT id FROM schema_migrations')).map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    const idType =
      db.kind === 'pg' ? 'INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    await db.tx(async (t) => {
      const blobType = db.kind === 'pg' ? 'BYTEA' : 'BLOB';
      for (const stmt of m.up) await t.run(stmt.replaceAll('{ID}', idType).replaceAll('{BLOB}', blobType));
      if(m.after) await m.after(t);
      await t.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', [m.id, new Date().toISOString()]);
    });
  }
}

export function isUniqueViolation(e) {
  return e?.code === '23505' || /UNIQUE constraint failed/i.test(e?.message || '');
}
