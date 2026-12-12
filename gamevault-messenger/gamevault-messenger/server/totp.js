import crypto from 'node:crypto';

// TOTP (RFC 6238, SHA-1, 6 цифр, шаг 30 с) — совместим с Google Authenticator, Aegis, 1Password и т.д.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP = 30;

export function base32Encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) {
    val = (val << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  let bits = 0, val = 0;
  const out = [];
  for (const ch of String(str).replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newSecret = () => base32Encode(crypto.randomBytes(20));

export function hotp(secretB32, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(code % 1_000_000).padStart(6, '0');
}

/** Проверяет код в окне ±1 шаг. Возвращает номер шага (для защиты от повторного использования) или null. */
export function verifyTotp(secretB32, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return null;
  const c = code.trim();
  const step = Math.floor(now / 1000 / STEP);
  for (const d of [0, -1, 1]) {
    const exp = hotp(secretB32, step + d);
    if (crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(c))) return step + d;
  }
  return null;
}

export const otpauthUrl = (secret, account, issuer) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;

// Секрет хранится в базе зашифрованным (AES-256-GCM, ключ выводится из SECRET): утечка дампа БД сама по себе не раскрывает 2FA.
const key = (cfg) => crypto.hkdfSync('sha256', cfg.secret, 'gvm-totp', 'totp-secret-v1', 32);
export function sealSecret(cfg, secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key(cfg)), iv);
  const ct = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}
export function openSecret(cfg, text) {
  const [iv, tag, ct] = String(text).split('.').map((x) => Buffer.from(x, 'base64url'));
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key(cfg)), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

export const newRecoveryCodes = (n = 10) =>
  Array.from({ length: n }, () => {
    const h = crypto.randomBytes(5).toString('hex');
    return `${h.slice(0, 5)}-${h.slice(5)}`;
  });
export const hashRecovery = (code) => crypto.createHash('sha256').update(String(code).trim().toLowerCase()).digest('hex');
