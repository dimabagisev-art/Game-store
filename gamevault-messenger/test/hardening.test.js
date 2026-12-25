import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { startServer, Client } from './helpers.js';

test('a weaker stored password hash is silently upgraded after a successful login', async () => {
  const srv = await startServer('sqlite', { bcryptCost: 6 });
  try {
    const a = new Client(srv);
    await a.register('rehash1');
    const weak = await bcrypt.hash('Correct-Horse-9', 4);
    await srv.db.run('UPDATE users SET password_hash = ? WHERE username_lc = ?', [weak, 'rehash1']);
    const b = new Client(srv);
    await b.login('rehash1');
    const row = await srv.db.get('SELECT password_hash FROM users WHERE username_lc = ?', ['rehash1']);
    assert.equal(bcrypt.getRounds(row.password_hash), 6);
    assert.ok(await bcrypt.compare('Correct-Horse-9', row.password_hash));
    const c = new Client(srv);
    await c.login('rehash1'); // новый хеш по-прежнему подходит
  } finally { await srv.close(); }
});

test('security headers: strict CSP, no framing, restrictive permissions', async () => {
  const srv = await startServer('sqlite');
  try {
    const r = await fetch(srv.origin + '/');
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(r.headers.get('permissions-policy'), /usb=\(\)/);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  } finally { await srv.close(); }
});
