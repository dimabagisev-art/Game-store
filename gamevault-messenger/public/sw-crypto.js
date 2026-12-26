// Расшифровка превью push-уведомления внутри service worker (классический скрипт: подключается через importScripts).
// Тот же формат, что и public/js/crypto.js + public/js/keystore.js. Дублирование нужно потому, что service worker не может
// надёжно импортировать ES-модули во всех браузерах; совместимость проверяет test/push.test.js (реальный sealFor → этот код).
// Сервер сообщения не читает: в push лежит тот же шифртекст, что и в базе. Ключи берутся из IndexedDB этого устройства.
(function (g) {
  const subtle = g.crypto.subtle;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function unb64u(str) {
    const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function b64u(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; };
  const cleanPub = (j) => ({ kty: 'EC', crv: 'P-256', x: j.x, y: j.y });

  async function keyIdOf(pub) {
    const h = new Uint8Array(await subtle.digest('SHA-256', enc.encode(`${pub.x}.${pub.y}`)));
    return b64u(h.subarray(0, 16));
  }
  function unpad(bytes) {
    const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
    if (n > bytes.length - 4) throw new Error('bad padding');
    return bytes.subarray(4, 4 + n);
  }

  /** backend: { get(store, key) } — IndexedDB в service worker или память в тестах. Возвращает расшифрованное содержимое сообщения или null. */
  async function decryptPush(backend, p) {
    const env = p && p.env;
    if (!env || env.v !== 1 || !p.sk || !p.rid || !p.senderId) return null;
    const rid = String(p.rid);
    // 1) ключ получателя из хранилища устройства (приватный JWK лежит зашифрованным неизвлекаемым ключом устройства)
    const deviceKey = await backend.get('device', rid);
    const rec = await backend.get('keys', `${rid}:${env.rk}`);
    if (!deviceKey || !rec || !rec.wrapped) return null;
    if(rec.wrapped.v!==undefined && rec.wrapped.v!==2) return null;
    const binding=rec.wrapped.v===2?{additionalData:enc.encode(JSON.stringify(['gvm-device-v2',rid,env.rk]))}:{};
    const privJwk = JSON.parse(dec.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64u(rec.wrapped.iv), ...binding }, deviceKey, unb64u(rec.wrapped.ct))));
    const priv = await subtle.importKey('jwk', privJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    // 2) ключ отправителя: только если собеседник уже закреплён у вас (TOFU) именно с этим ключом — иначе текст не показываем
    const pin = await backend.get('peers', `${rid}:${p.senderId}`);
    if (!pin || pin.keyId !== env.sk) return null;
    if ((await keyIdOf(p.sk)) !== env.sk) return null;
    const spub = await subtle.importKey('jwk', cleanPub(p.sk), { name: 'ECDH', namedCurve: 'P-256' }, true, []);
    const eph = await subtle.importKey('raw', unb64u(env.e), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const dh1 = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: eph }, priv, 256));
    const dh2 = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: spub }, priv, 256));
    const ikm = await subtle.importKey('raw', concat(dh1, dh2), 'HKDF', false, ['deriveKey']);
    const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: unb64u(env.s), info: enc.encode(`gvm-msg-v1|${env.rk}|${env.sk}`) }, ikm, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const aad = enc.encode(JSON.stringify(['gvm1', p.convId, p.mid, 'm', 0, p.senderId, p.rid, env.rk, env.sk]));
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64u(env.i), additionalData: aad }, key, unb64u(env.c));
    return JSON.parse(dec.decode(unpad(new Uint8Array(pt))));
  }

  const L = {
    ru: { msg: 'Новое сообщение', file: 'Файл', poll: 'Опрос' },
    uk: { msg: 'Нове повідомлення', file: 'Файл', poll: 'Опитування' },
    en: { msg: 'New message', file: 'File', poll: 'Poll' },
  };
  const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  function previewOf(pl, lang) {
    const l = L[lang] || L.ru;
    if (!pl) return '';
    if (pl.t === 'text') return String(pl.body || '');
    if (pl.t === 'poll') return '📊 ' + String(pl.q || l.poll);
    if (pl.t === 'file') {
      const ty = String(pl.type || '');
      return (/^image\//.test(ty) ? '🖼 ' : /^audio\//.test(ty) ? '🎤 ' : /^video\//.test(ty) ? '🎬 ' : '📎 ') + (pl.caption || pl.name || l.file);
    }
    return '';
  }

  /** Заголовок и текст уведомления. Любая ошибка расшифровки → нейтральный текст (имя отправителя без содержимого). */
  async function describePush(backend, p) {
    const l = L[p && p.lang] || L.ru;
    if (!p) return { title: 'GameVault Messenger', body: l.msg };
    const who = p.name ? (p.group ? `${p.name} · ${p.group}` : p.name) : 'GameVault Messenger';
    let body = l.msg;
    if (p.env) {
      try {
        const pl = await decryptPush(backend, p);
        const txt = previewOf(pl, p.lang);
        if (txt) body = clip(txt, 160);
      } catch (e) { /* ключ недоступен — показываем только имя */ }
    }
    return { title: who, body };
  }

  g.GVMPush = { decryptPush, describePush, previewOf };
})(typeof self !== 'undefined' ? self : globalThis);
