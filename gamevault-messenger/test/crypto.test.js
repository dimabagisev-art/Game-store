import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIdentity, openIdentity, sealFor, openEnvelope, encryptFile, decryptFile, safetyNumber, exportBackup, importBackup, keyIdOf, b64u } from '../public/js/crypto.js';
import { createKeystore, memoryBackend } from '../public/js/keystore.js';

const ctx = (o = {}) => ({ convId: 1, mid: 'm'.repeat(18), kind: 'm', rev: 0, senderId: 1, recipientId: 2, ...o });

async function pair() {
  const a = await generateIdentity(); const b = await generateIdentity();
  return { a, b, A: await openIdentity(a), B: await openIdentity(b) };
}

test('шифрование и расшифровка: получатель и отправитель (своя копия)', async () => {
  const { a, b, A, B } = await pair();
  const payload = { t: 'text', body: 'Привет, мир 🌍' };
  const env = await sealFor(A, { keyId: b.keyId, pubJwk: b.pubJwk }, payload, ctx());
  assert.deepEqual(await openEnvelope(B, env, a.pubJwk, ctx()), payload);
  const self = await sealFor(A, { keyId: a.keyId, pubJwk: a.pubJwk }, payload, ctx({ recipientId: 1 }));
  assert.deepEqual(await openEnvelope(A, self, a.pubJwk, ctx({ recipientId: 1 })), payload);
  assert.ok(!JSON.stringify(env).includes('Привет'), 'в конверте нет открытого текста');
});

test('каждый конверт уникален (эфемерный ключ, соль, nonce)', async () => {
  const { b, A } = await pair();
  const e1 = await sealFor(A, { keyId: b.keyId, pubJwk: b.pubJwk }, { t: 'text', body: 'x' }, ctx());
  const e2 = await sealFor(A, { keyId: b.keyId, pubJwk: b.pubJwk }, { t: 'text', body: 'x' }, ctx());
  assert.notEqual(e1.c, e2.c); assert.notEqual(e1.e, e2.e); assert.notEqual(e1.s, e2.s); assert.notEqual(e1.i, e2.i);
});

test('подмена: чужой ключ, другой чат/сообщение/получатель/ревизия — расшифровка отказывает', async () => {
  const { a, b, A, B } = await pair();
  const eve = await openIdentity(await generateIdentity());
  const env = await sealFor(A, { keyId: b.keyId, pubJwk: b.pubJwk }, { t: 'text', body: 'секрет' }, ctx());
  await assert.rejects(openEnvelope(eve, env, a.pubJwk, ctx()), /another key/);
  for (const bad of [{ convId: 2 }, { mid: 'z'.repeat(18) }, { kind: 'c' }, { rev: 1 }, { senderId: 9 }, { recipientId: 9 }]) {
    await assert.rejects(openEnvelope(B, env, a.pubJwk, ctx(bad)), undefined, 'контекст ' + JSON.stringify(bad));
  }
  // модификация шифртекста / соли / эфемерного ключа
  for (const f of ['c', 's', 'i']) {
    const t = { ...env, [f]: b64u(new Uint8Array(f === 'c' ? 40 : f === 's' ? 32 : 12)) };
    await assert.rejects(openEnvelope(B, t, a.pubJwk, ctx()));
  }
  // подмена отправителя: сервер выдаёт ключ другого человека как «ключ отправителя»
  const mal = await generateIdentity();
  await assert.rejects(openEnvelope(B, env, mal.pubJwk, ctx()), /sender key mismatch/);
  const forged = { ...env, sk: mal.keyId };
  await assert.rejects(openEnvelope(B, forged, mal.pubJwk, ctx()), 'нельзя выдать себя за отправителя без его приватного ключа');
});

test('аутентификация отправителя: сообщение, собранное «от имени» Alice чужим ключом, не проходит', async () => {
  const { a, b, B } = await pair();
  const mallory = await openIdentity(await generateIdentity());
  // Mallory знает публичные ключи и шифрует «как будто» от Alice, указывая sk=Alice
  const env = await sealFor(mallory, { keyId: b.keyId, pubJwk: b.pubJwk }, { t: 'text', body: 'я Alice' }, ctx());
  const spoof = { ...env, sk: a.keyId };
  await assert.rejects(openEnvelope(B, spoof, a.pubJwk, ctx()));
});

test('файлы: шифрование, обнаружение порчи', async () => {
  const data = new Uint8Array(100_000).map((_, i) => i % 251);
  const f = await encryptFile(data);
  assert.notDeepEqual(f.data.subarray(0, 64), data.subarray(0, 64));
  assert.deepEqual(await decryptFile(f.data, f.key, f.iv), data);
  const bad = f.data.slice(); bad[500] ^= 1;
  await assert.rejects(decryptFile(bad, f.key, f.iv));
});

test('номер безопасности симметричен и меняется при смене ключа', async () => {
  const a = await generateIdentity(); const b = await generateIdentity(); const c = await generateIdentity();
  const n1 = await safetyNumber(a.pubJwk, b.pubJwk);
  assert.equal(n1, await safetyNumber(b.pubJwk, a.pubJwk));
  assert.match(n1, /^(\d{5} ){11}\d{5}$/);
  assert.notEqual(n1, await safetyNumber(a.pubJwk, c.pubJwk));
});

test('keyId соответствует серверной формуле', async () => {
  const a = await generateIdentity();
  const { keyIdOf: serverKeyId } = await import('../server/routes/users.js');
  assert.equal(a.keyId, serverKeyId(a.pubJwk));
  assert.equal(a.keyId, await keyIdOf(a.pubJwk));
});

test('резервная копия: верная фраза, неверная фраза, повреждение', async () => {
  const a = await generateIdentity();
  const recs = [{ keyId: a.keyId, pubJwk: a.pubJwk, privJwk: a.privJwk, current: true }];
  const blob = await exportBackup(recs, 'correct horse battery', { iter: 100_000 });
  assert.ok(!blob.includes(a.privJwk.d), 'приватный ключ не виден в копии');
  assert.deepEqual(await importBackup(blob, 'correct horse battery'), recs);
  await assert.rejects(importBackup(blob, 'wrong phrase here'), /Неверная/);
  const o = JSON.parse(blob); o.ct = o.ct.slice(0, -4) + 'AAAA';
  await assert.rejects(importBackup(JSON.stringify(o), 'correct horse battery'));
  await assert.rejects(exportBackup(recs, 'short'), /не короче/);
});

test('хранилище ключей: приватный ключ хранится только в обёрнутом виде; перенос на новое устройство', async () => {
  const be = memoryBackend();
  const ks = createKeystore(be, 7);
  assert.equal(await ks.current(), null);
  const k1 = await ks.create();
  const raw = JSON.stringify([...(await be.all('keys', '7:'))]);
  assert.ok(!raw.includes('"d"'), 'в хранилище нет открытого приватного JWK');
  const k2 = await ks.create();
  assert.notEqual(k1.keyId, k2.keyId);
  assert.equal((await ks.current()).keyId, k2.keyId);
  assert.ok(await ks.get(k1.keyId), 'старые ключи остаются для чтения истории');
  // перенос: экспорт → импорт в пустое хранилище другого устройства
  const blob = await exportBackup(await ks.exportRecords(), 'transfer-phrase-1', { iter: 100_000 });
  const ks2 = createKeystore(memoryBackend(), 7);
  await ks2.importRecords(await importBackup(blob, 'transfer-phrase-1'));
  assert.equal((await ks2.current()).keyId, k2.keyId);
  const env = await sealFor(await ks.current(), { keyId: k1.keyId, pubJwk: k1.pubJwk }, { t: 'text', body: 'старое' }, ctx());
  assert.deepEqual(await openEnvelope(await ks2.get(k1.keyId), env, k2.pubJwk, ctx()), { t: 'text', body: 'старое' });
  await ks.wipe();
  assert.equal(await ks.current(), null);
});

test('device key binding, legacy reads and validation before restore',async()=>{
  const be=memoryBackend(), ks=createKeystore(be,7);
  const current=await ks.create();
  const [rec]=await ks.exportRecords();
  await assert.rejects(ks.importRecords([{...rec,keyId:'wrong'}]));
  assert.equal((await ks.current()).keyId,current.keyId);
  const row=await be.get('keys','7:'+current.keyId);
  assert.equal(row.wrapped.v,2);
  await be.put('keys','7:other',row);
  await assert.rejects(createKeystore(be,7).get('other'));
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv},await be.get('device','7'),
    new TextEncoder().encode(JSON.stringify(rec.privJwk)));
  await be.put('keys','7:'+current.keyId,{...row,wrapped:{iv:b64u(iv),ct:b64u(ct)}});
  assert.equal((await createKeystore(be,7).current()).keyId,current.keyId);
  await assert.rejects(sealFor(current,{...rec,keyId:'wrong'},{},ctx()));
});
