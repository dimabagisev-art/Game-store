import { nowIso } from './util.js';

// Системные настройки, которые администратор меняет в панели (хранятся в таблице settings).
export const SETTING_DEFAULTS = {
  registration_enabled: '1',
  announcement: '',
  // Контакт и оператор персональных данных — показываются в политике конфиденциальности (задаёт владелец в админ-панели)
  contact_email: '',
  operator_name: '',
};

export async function getSetting(db, key) {
  const row = await db.get('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : SETTING_DEFAULTS[key] ?? '';
}

export async function getSettings(db) {
  const rows = await db.all('SELECT key, value FROM settings');
  const out = { ...SETTING_DEFAULTS };
  for (const r of rows) if (r.key in SETTING_DEFAULTS) out[r.key] = r.value;
  return out;
}

export async function setSetting(db, key, value) {
  if (!(key in SETTING_DEFAULTS)) throw new Error('Неизвестная настройка');
  await db.run(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    [key, String(value), nowIso()]
  );
}
