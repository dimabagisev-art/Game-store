import { assertProductionConfig, loadConfig } from './config.js';
import { openDb } from './db.js';
import { seedAdmin } from './seed.js';
import { createApp } from './app.js';

const cfg = loadConfig();

try {
  assertProductionConfig(cfg);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const db = await openDb(cfg);
console.log(`[db] используется ${db.kind === 'pg' ? 'PostgreSQL' : 'SQLite (' + cfg.sqlitePath + ')'}`);
await seedAdmin(db, cfg);

const app = await createApp({ db, cfg });
const { sessions, hub, maintenance } = app.locals;
import { locked } from './control.js';
const clean = async () => { if(!await locked(db)) await sessions.cleanupExpired(); };
await clean();
const cleaner = setInterval(clean, 6 * 3600_000);
cleaner.unref();
app.locals.ctx.fair.start();
maintenance.start(); // новости по расписанию, отложенные сообщения, напоминания, автоудаление

const server = app.listen(cfg.port, '0.0.0.0', () => {
  console.log(`[server] GameVault Messenger запущен: http://localhost:${cfg.port}`);
});
hub.attach(server);

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[server] ${signal}: останавливаюсь…`);
  maintenance.stop();
  await app.locals.ctx.fair.stop();
  await hub.close();
  server.close(async () => {
    try { await db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
