import bcrypt from 'bcryptjs';
import { nowIso } from './util.js';

/** Создаёт администратора из ADMIN_EMAIL / ADMIN_PASSWORD, если его ещё нет. Пароль в базе — только bcrypt-хеш. */
export async function seedAdmin(db, cfg) {
  if (!cfg.adminEmail || !cfg.adminPassword) return null;
  if (cfg.adminPassword.length < 10) {
    console.warn('[seed] ADMIN_PASSWORD короче 10 символов — администратор не создан.');
    return null;
  }
  const existing = await db.get('SELECT id, role FROM users WHERE email = ?', [cfg.adminEmail]);
  if (existing) {
    // Пользователь из ADMIN_EMAIL — владелец системы.
    if (existing.role !== 'owner') await db.run(`UPDATE users SET role = 'owner' WHERE id = ?`, [existing.id]);
    return existing.id;
  }
  const name = cfg.adminUsername.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'admin';
  const taken = await db.get('SELECT id FROM users WHERE username_lc = ?', [name]);
  const username = taken ? `${name}${Math.floor(Math.random() * 9000 + 1000)}` : name;
  const hash = await bcrypt.hash(cfg.adminPassword, cfg.bcryptCost);
  const now = nowIso();
  const row = await db.get(
    `INSERT INTO users (email, username, username_lc, display_name, password_hash, role, status, email_verified_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'owner', 'active', ?, ?) RETURNING id`,
    [cfg.adminEmail, username, username.toLowerCase(), 'Владелец', hash, now, now]
  );
  console.log(`[seed] создан администратор @${username}`);
  return row.id;
}
