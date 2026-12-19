import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client } from './helpers.js';

const L = { register: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 }, api: { windowMs: 60000, limit: 100000 } };

for (const kind of ['sqlite', 'pg']) {
  test(`GVAM, NFT, рынок, PIN, верификация, имена, поддержка [${kind}]`, async (t) => {
    const srv = await startServer(kind, { limits: L });
    t.after(() => srv.close());
    const mk = async (n) => { const c = new Client(srv); const r = await c.register(n); assert.equal(r.status, 201, JSON.stringify(r.data)); c.id = r.data.user.id; return c; };
    const [a, b, c] = [await mk('alicia'), await mk('bobbie'), await mk('carlos')];
    const owner = new Client(srv);
    assert.equal((await owner.login('admin@example.com', 'AdminPass-12345')).status, 200);
    owner.id = (await owner.get('/auth/me')).data.user.id;
    const PIN = '482916';
    const credit = (u, n) => owner.post('/admin/gvam/adjust', { userId: u.id, type: 'credit', amount: n, reason: 'тестовое начисление' });
    const confirm = async (u, op, params, pin = PIN) => {
      const p = await u.post('/wallet/confirm', { op, params });
      if (p.status !== 201) return { p };
      const e = await u.post(`/wallet/confirm/${p.data.id}/execute`, { pin });
      return { p, e, id: p.data.id };
    };
    const gvamBal = async (u) => (await u.get('/gvam/wallet')).data.gvam.balance;
    const gvcBal = async (u) => (await u.get('/gvam/wallet')).data.gvc.balance;

    await t.test('PIN: создание, слабый PIN, подтверждение, перебор', async () => {
      assert.equal((await a.post('/wallet/confirm', { op: 'exchange', params: { dir: 'buy', gvam: 1 } })).status, 428, 'без PIN операции недоступны');
      assert.equal((await a.post('/wallet/pin', { pin: '123456', pin2: '123456' })).status, 400, 'слабый PIN');
      assert.equal((await a.post('/wallet/pin', { pin: '48', pin2: '48' })).status, 400);
      assert.equal((await a.post('/wallet/pin', { pin: PIN, pin2: '482917' })).status, 400, 'подтверждение не совпало');
      assert.equal((await a.post('/wallet/pin', { pin: PIN, pin2: PIN })).status, 200);
      const row = await srv.db.get('SELECT pin_hash FROM wallet_security WHERE user_id = ?', [a.id]);
      assert.ok(row.pin_hash.startsWith('s1$') && !row.pin_hash.includes(PIN), 'PIN хранится только как хеш с солью');
      for (const u of [b, c]) assert.equal((await u.post('/wallet/pin', { pin: PIN, pin2: PIN })).status, 200);
      // перебор
      const p = await c.post('/wallet/confirm', { op: 'exchange', params: { dir: 'buy', gvam: 1 } });
      let last;
      for (let i = 0; i < 5; i++) last = await c.post(`/wallet/confirm/${p.data.id}/execute`, { pin: '000111' });
      assert.equal(last.status, 403);
      const locked = await c.post(`/wallet/confirm/${p.data.id}/execute`, { pin: PIN });
      assert.equal(locked.status, 423, 'после 5 ошибок даже верный PIN временно блокируется');
      await srv.db.run('UPDATE wallet_security SET locked_until = NULL, failed_count = 0 WHERE user_id = ?', [c.id]);
    });

    await t.test('курс, обмен, повтор и подмена', async () => {
      const q = (await a.get('/gvam/quote?dir=buy&amount=5')).data;
      assert.equal(q.rate, 10); assert.equal(q.gross, 50); assert.equal(q.fee, 1); assert.equal(q.total, 51);
      assert.equal((await a.get('/gvam/quote?dir=buy&amount=-5')).status, 400);
      assert.equal((await a.get('/gvam/quote?dir=xx&amount=5')).status, 400);
      const before = await gvcBal(a);
      const r = await confirm(a, 'exchange', { dir: 'buy', gvam: 5, total: 1, rate: 0.0001 }); // клиентские «сумма/курс» игнорируются
      assert.equal(r.e.status, 200, JSON.stringify(r.e.data));
      assert.equal(await gvamBal(a), 5);
      assert.equal(await gvcBal(a), before - 51);
      assert.equal((await a.post(`/wallet/confirm/${r.id}/execute`, { pin: PIN })).status, 409, 'повторное выполнение невозможно');
      assert.equal(await gvamBal(a), 5);
      assert.equal((await b.post(`/wallet/confirm/${r.id}/execute`, { pin: PIN })).status, 404, 'чужое подтверждение недоступно');
      // не хватает GVC
      const big = await confirm(b, 'exchange', { dir: 'buy', gvam: 1000 });
      assert.equal(big.e.status, 402);
      // продажа
      const s = await confirm(a, 'exchange', { dir: 'sell', gvam: 2 });
      assert.equal(s.e.status, 200);
      assert.equal(await gvamBal(a), 3);
      assert.equal((await confirm(a, 'exchange', { dir: 'sell', gvam: 50 })).e.status, 402, 'нельзя продать больше, чем есть');
      assert.equal(await gvamBal(a), 3);
      const ex = (await a.get('/gvam/exchanges')).data.items; assert.equal(ex.length, 2);
      const txs = (await a.get('/gvam/transactions?q=exchange')).data.items; assert.ok(txs.length >= 2);
    });

    await t.test('модель курса и ручное управление', async () => {
      const g0 = srv.app.locals.ctx.gvam;
      const r0 = (await a.get('/gvam/rate?range=24h')).data.rate;
      await srv.db.run('UPDATE gvam_market SET demand = 400 WHERE id = 1');
      await g0.tick({ force: true });
      const r1 = (await a.get('/gvam/rate')).data.rate;
      assert.ok(r1 > r0, `спрос поднял курс (${r0} → ${r1})`);
      await srv.db.run('UPDATE gvam_market SET demand = -4000 WHERE id = 1');
      await g0.tick({ force: true });
      assert.ok((await a.get('/gvam/rate')).data.rate < r1, 'массовая продажа снижает курс');
      for (const range of ['1h', '24h', '7d', '30d', 'all']) { const d = (await a.get(`/gvam/rate?range=${range}`)).data; assert.ok(d.points.length >= 1 && d.max >= d.min); }
      assert.equal((await a.post('/admin/gvam/rate', { rate: 99, reason: 'хочу курс' })).status, 403);
      assert.equal((await owner.post('/admin/gvam/rate', { rate: 10, reason: 'x' })).status, 400, 'причина обязательна');
      assert.equal((await owner.post('/admin/gvam/rate', { rate: 10, reason: 'возврат к базе' })).status, 200);
      assert.equal((await a.get('/gvam/rate')).data.rate, 10);
      assert.equal((await owner.put('/admin/gvam/settings', { key: 'paused', value: 1, reason: 'проверка паузы' })).status, 200);
      assert.equal((await confirm(a, 'exchange', { dir: 'buy', gvam: 1 })).p.status, 503, 'пауза блокирует операции');
      assert.equal((await owner.put('/admin/gvam/settings', { key: 'paused', value: 0, reason: 'снимаем паузу' })).status, 200);
      const log = await srv.db.all(`SELECT event FROM audit_log WHERE event LIKE 'gvam.%'`);
      assert.ok(log.some((x) => x.event === 'gvam.rate.manual') && log.some((x) => x.event === 'gvam.setting'), 'ручные изменения в журнале');
    });

    await t.test('корректировки балансов: право, причина, журнал', async () => {
      assert.equal((await a.post('/admin/gvam/adjust', { userId: a.id, type: 'credit', amount: 999, reason: 'сам себе' })).status, 403);
      assert.equal((await owner.post('/admin/gvam/adjust', { userId: a.id, type: 'credit', amount: 10, reason: '' })).status, 400);
      const w0 = await gvamBal(b);
      assert.equal((await credit(b, 300)).status, 201);
      assert.equal(await gvamBal(b), w0 + 300);
      assert.equal((await owner.post('/admin/gvam/adjust', { userId: b.id, type: 'debit', amount: 999999, reason: 'слишком много' })).status, 402, 'ниже нуля нельзя');
      const tx = await srv.db.get(`SELECT actor_id, reason FROM gvam_transactions WHERE kind = 'admin_credit' AND user_id = ?`, [b.id]);
      assert.equal(tx.actor_id, owner.id); assert.ok(tx.reason);
      await credit(c, 200); await credit(a, 200);
    });

    let slug, items;
    await t.test('NFT-коллекция: черновик, предпросмотр, публикация, уникальность', async () => {
      assert.equal((await a.post('/admin/nft/collections', { name: 'Хак', supply: 5, basePrice: 5 })).status, 403);
      assert.equal((await owner.post('/admin/nft/collections', { name: 'X', supply: 5, basePrice: 5 })).status, 400);
      assert.equal((await owner.post('/admin/nft/collections', { name: 'Big', supply: 501, basePrice: 5 })).status, 400, 'максимум 500');
      const cr = await owner.post('/admin/nft/collections', { name: 'Neon Foxes', description: 'тест', supply: 12, basePrice: 10, artGlyph: '★' });
      assert.equal(cr.status, 201, JSON.stringify(cr.data));
      const col = cr.data.collection; slug = col.slug;
      assert.equal((await a.get('/nft/collections')).data.items.length, 0, 'черновик не виден пользователям');
      const pv = await owner.post(`/admin/nft/collections/${col.id}/preview`, {});
      assert.equal(pv.data.items.length, 12);
      assert.equal((await owner.put(`/admin/nft/collections/${col.id}`, { description: 'новое описание' })).status, 200);
      assert.equal((await owner.post(`/admin/nft/collections/${col.id}/publish`, {})).status, 200);
      assert.equal((await owner.post(`/admin/nft/collections/${col.id}/publish`, {})).status, 409, 'повторная публикация');
      assert.equal((await owner.put(`/admin/nft/collections/${col.id}`, { supply: 20 })).status, 409, 'тираж после публикации не меняется');
      const m = (await a.get(`/nft/market?collection=${slug}&limit=60`)).data;
      assert.equal(m.total, 12);
      items = m.items;
      assert.equal(new Set(items.map((i) => i.id)).size, 12, 'ID уникальны');
      assert.equal(new Set(items.map((i) => i.number)).size, 12, 'номера уникальны');
      assert.ok(items.every((i) => ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'].includes(i.rarity) && i.attrs.pattern >= 1));
      assert.ok((await a.get(`/nft/market?collection=${slug}&sort=price_desc&limit=3`)).data.items[0].listing.price >= items[0].listing.price - 1e9);
      const rare = (await a.get(`/nft/market?collection=${slug}&rarity=${items[0].rarity}`)).data;
      assert.ok(rare.items.every((i) => i.rarity === items[0].rarity));
      assert.equal((await a.get(`/nft/market?q=%23${items[0].number}`)).data.items.length >= 1, true);
    });

    let itemId, listingId, ctx_winner, ctx_loser;
    await t.test('покупка NFT: подтверждение, баланс, двойная покупка', async () => {
      const cheap = (await a.get(`/nft/market?collection=${slug}&sort=price_asc&limit=5`)).data.items;
      const [x, y] = cheap;
      itemId = x.id; listingId = x.listing.id;
      const before = await gvamBal(b);
      const bad = await confirm(b, 'nft_buy', { listingId: 'nope' });
      assert.equal(bad.p.status, 409);
      // гонка: два покупателя одновременно
      const [p1, p2] = await Promise.all([b.post('/wallet/confirm', { op: 'nft_buy', params: { listingId } }), c.post('/wallet/confirm', { op: 'nft_buy', params: { listingId } })]);
      const [e1, e2] = await Promise.all([b.post(`/wallet/confirm/${p1.data.id}/execute`, { pin: PIN }), c.post(`/wallet/confirm/${p2.data.id}/execute`, { pin: PIN })]);
      const codes = [e1.status, e2.status].sort();
      assert.deepEqual(codes, [200, 409], `ровно одна покупка: ${codes}`);
      const winner = e1.status === 200 ? b : c, loser = winner === b ? c : b;
      const d = (await winner.get(`/nft/item/${itemId}`)).data.item;
      assert.equal(d.ownerId, winner.id); assert.equal(d.mine, true); assert.equal(d.history[0].kind, 'primary');
      assert.equal(await gvamBal(loser), loser === b ? before : 200, 'проигравший не заплатил');
      assert.equal(await gvamBal(winner), (winner === b ? before : 200) - x.listing.price);
      assert.equal((await loser.get(`/nft/item/${itemId}`)).data.item.mine, false);
      ctx_winner = winner; ctx_loser = loser;
      assert.equal((await a.get('/nft/mine')).data.items.length, 0);
      assert.equal((await winner.get('/nft/mine')).data.items.length, 1);
    });

    await t.test('продажа и перепродажа: чужой NFT, комиссия, отмена', async () => {
      const seller = ctx_winner, buyer = ctx_loser;
      assert.equal((await confirm(buyer, 'nft_list', { itemId, price: 50 })).p.status, 403, 'чужой NFT выставить нельзя');
      assert.equal((await confirm(seller, 'nft_list', { itemId, price: 0 })).p.status, 400);
      const l = await confirm(seller, 'nft_list', { itemId, price: 100 });
      assert.equal(l.e.status, 200, JSON.stringify(l.e.data));
      assert.equal((await confirm(seller, 'nft_list', { itemId, price: 120 })).e.status, 409, 'вторая заявка на тот же NFT');
      const lid = l.e.data.result.id;
      assert.equal((await seller.get(`/nft/item/${itemId}`)).data.item.listing.price, 100);
      assert.equal((await confirm(seller, 'nft_gift', { itemId, toUserId: buyer.id })).e.status, 409, 'пока на продаже — не передать');
      assert.equal((await buyer.post('/nft/cancel-listing', { listingId: lid })).status, 404, 'чужое объявление не отменить');
      assert.equal((await seller.post('/nft/cancel-listing', { listingId: lid })).status, 200);
      assert.equal((await confirm(buyer, 'nft_buy', { listingId: lid })).p.status, 409, 'снятое объявление не купить');
      const l2 = (await confirm(seller, 'nft_list', { itemId, price: 100 })).e.data.result.id;
      assert.equal((await confirm(seller, 'nft_buy', { listingId: l2 })).p.status, 400, 'нельзя купить своё');
      const s0 = await gvamBal(seller), b0 = await gvamBal(buyer);
      const buy = await confirm(buyer, 'nft_buy', { listingId: l2 });
      assert.equal(buy.e.status, 200);
      assert.equal(await gvamBal(buyer), b0 - 100);
      assert.equal(await gvamBal(seller), s0 + 95, 'комиссия 5% удержана с продавца');
      const d = (await buyer.get(`/nft/item/${itemId}`)).data.item;
      assert.equal(d.ownerId, buyer.id); assert.equal(d.history[0].kind, 'sale'); assert.equal(d.priceHistory.length, 2);
      assert.equal(d.stats.sales >= 2, true);
      assert.equal((await seller.get('/nft/sales')).data.items.length >= 2, true);
      // обычная передача
      assert.equal((await confirm(buyer, 'nft_gift', { itemId, toUserId: a.id })).e.status, 200);
      assert.equal((await a.get('/nft/mine')).data.items.length, 1);
      assert.equal((await seller.post('/nft/featured', { itemId, on: true })).status, 403);
      assert.equal((await a.post('/nft/featured', { itemId, on: true })).status, 200);
      // скрытие коллекции
      assert.equal((await b.get(`/users/${a.id}/nft`)).data.items.length, 1);
      assert.equal((await a.put('/wallet/prefs', { nftPublic: false })).status, 200);
      assert.equal((await b.get(`/users/${a.id}/nft`)).data.hidden, true, 'скрытая коллекция не видна другим');
      assert.equal((await a.get(`/users/${a.id}/nft`)).data.items.length, 1);
      // изъятие — только по отдельному праву и причине
      assert.equal((await a.post(`/admin/nft/items/${itemId}/return`, { reason: 'просто так' })).status, 403);
      assert.equal((await owner.post(`/admin/nft/items/${itemId}/return`, {})).status, 400);
    });

    await t.test('заморозка кошелька и смена PIN', async () => {
      assert.equal((await a.post('/wallet/freeze', { on: true })).status, 200);
      assert.equal((await a.post('/wallet/confirm', { op: 'exchange', params: { dir: 'buy', gvam: 1 } })).status, 423);
      assert.equal((await a.post('/wallet/freeze', { on: false, pin: '999000' })).status, 403, 'разморозка по неверному PIN');
      assert.equal((await a.post('/wallet/freeze', { on: false, pin: PIN })).status, 200);
      assert.equal((await owner.post(`/admin/wallet/${a.id}/freeze`, { on: true, reason: 'подозрение на взлом' })).status, 200);
      assert.equal((await a.post('/wallet/freeze', { on: false, pin: PIN })).status, 403, 'снять заморозку сотрудника пользователь не может');
      assert.equal((await owner.post(`/admin/wallet/${a.id}/freeze`, { on: false, reason: 'проверили, всё хорошо' })).status, 200);
      assert.equal((await a.post('/wallet/pin', { pin: '735192', pin2: '735192', oldPin: '111999' })).status, 403);
      assert.equal((await a.post('/wallet/pin', { pin: '735192', pin2: '735192', oldPin: PIN })).status, 200);
      assert.equal((await a.post('/wallet/pin/reset', { password: 'wrong' })).status, 403);
      assert.equal((await a.post('/wallet/pin/reset', { password: 'Correct-Horse-9' })).status, 200);
      assert.equal((await a.get('/wallet/security')).data.pinSet, false);
    });

    await t.test('верификация: виды, маршрутизация жалоб, неприкосновенность', async () => {
      const adm = await mk('adminio');
      assert.equal((await owner.post(`/admin/users/${adm.id}/role`, { password: 'AdminPass-12345', role: 'administrator' })).status, 200);
      await adm.login('adminio');
      const dev = await mk('devguy'), team = await mk('teamguy'), com = await mk('comguy'), rep = await mk('reporter');
      assert.equal((await adm.post('/admin/verify/grant', { userId: dev.id, kind: 'developer' })).status, 403, 'developer выдаёт только владелец');
      assert.equal((await a.post('/admin/verify/grant', { userId: dev.id, kind: 'team' })).status, 403);
      assert.equal((await owner.post('/admin/verify/grant', { userId: dev.id, kind: 'developer' })).status, 201);
      assert.equal((await adm.post('/admin/verify/grant', { userId: team.id, kind: 'team' })).status, 201);
      assert.equal((await adm.post('/admin/verify/grant', { userId: com.id, kind: 'community' })).status, 201);
      assert.equal((await c.get(`/users/${dev.id}`)).data.user.verified, 'developer');
      assert.equal((await c.get(`/users/${team.id}`)).data.user.verified, 'team');
      // жалобы
      for (const u of [dev, team, com]) assert.equal((await rep.post('/reports', { category: 'abuse', userId: u.id, details: 'жалоба на аккаунт' })).status, 201);
      const plain = await mk('plainguy');
      assert.equal((await rep.post('/reports', { category: 'abuse', userId: plain.id, details: 'обычная жалоба' })).status, 201);
      const seen = async (x) => (await x.get('/admin/reports')).data.items.map((i) => i.reportedName || i.reported?.username || i.reportedId);
      const ownerSees = (await owner.get('/admin/reports')).data.items.length;
      const admSees = (await adm.get('/admin/reports')).data.items.length;
      assert.equal(ownerSees, 4, 'владелец видит все');
      assert.equal(admSees, 2, 'админ видит обычную и «от команды», но не developer/community');
      const devReport = (await srv.db.get(`SELECT id FROM reports WHERE reported_id = ?`, [dev.id])).id;
      assert.equal((await adm.get(`/admin/reports/${devReport}`)).status, 404);
      assert.equal((await owner.get(`/admin/reports/${devReport}`)).status, 200);
      // наказания
      const sanc = (x, u) => x.post(`/admin/users/${u.id}/sanction`, { kind: 'warn', reason: 'проверка' });
      assert.equal((await sanc(adm, dev)).status, 403, 'админ не трогает developer');
      assert.equal((await sanc(adm, team)).status, 403, 'админ не наказывает «от команды»');
      assert.equal((await sanc(adm, com)).status, 201, 'community наказуем администрацией');
      assert.equal((await sanc(owner, team)).status, 201, 'владелец может');
      assert.equal((await adm.post('/admin/verify/revoke', { userId: team.id, reason: 'проверка' })).status, 403);
      // привилегия: иммунитет к автоспам-блоку
      assert.equal((await owner.put('/admin/verify/settings', { key: 'spam_immunity', value: false })).status, 200);
      assert.equal((await adm.put('/admin/verify/settings', { key: 'spam_immunity', value: true })).status, 403, 'настройки привилегий — по праву settings.manage');
      await owner.put('/admin/verify/settings', { key: 'spam_immunity', value: true });
    });

    await t.test('бот @Verification: скрыт, меню, заявка, жалоба, отказ', async () => {
      assert.deepEqual((await a.get('/bots/search?q=verif')).data.items, []);
      assert.equal((await a.get('/bots/search?q=@Verification')).data.items.length, 1);
      const m = (await a.post('/bot/verification', { action: 'start' })).data;
      assert.equal(m.buttons.length, 4);
      assert.equal((await a.post('/bot/verification', { action: 'apply_submit', body: 'коротко' })).status, 400);
      assert.equal((await a.post('/bot/verification', { action: 'apply_submit', body: 'Я стример и автор модов, у меня большая аудитория в сообществе.' })).status, 403, 'аккаунт слишком новый');
      await srv.db.run(`UPDATE users SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`, [a.id]);
      assert.equal((await a.post('/bot/verification', { action: 'apply_submit', body: 'Я стример и автор модов, у меня большая аудитория в сообществе.' })).status, 200);
      assert.equal((await a.post('/bot/verification', { action: 'apply_submit', body: 'Я стример и автор модов, у меня большая аудитория в сообществе.' })).status, 409, 'вторая заявка');
      assert.equal((await a.get('/admin/verify/requests')).status, 403);
      const reqs = (await owner.get('/admin/verify/requests')).data.items;
      assert.equal(reqs.length, 1);
      assert.equal((await owner.post(`/admin/verify/requests/${reqs[0].id}`, { approve: true })).status, 200);
      assert.equal((await a.get('/verify/me')).data.verified, 'community');
      // жалоба на аккаунт из бота — только владельцу
      assert.equal((await b.post('/bot/verification', { action: 'complain_submit', username: 'alicia', text: 'подозрительное поведение аккаунта' })).status, 200);
      const rr = await srv.db.get(`SELECT route FROM reports WHERE category = 'verified' AND reported_id = ?`, [a.id]);
      assert.equal(rr.route, 'owner');
      assert.equal((await b.post('/bot/verification', { action: 'complain_submit', username: 'carlos', text: 'у него нет верификации вообще' })).status, 400);
      // снятие навсегда
      const rm = await a.post('/bot/verification', { action: 'remove' });
      assert.deepEqual(rm.data.buttons.map((x) => x.id), ['remove_confirm', 'start']);
      assert.equal((await a.get('/verify/me')).data.verified, 'community', 'пока не подтвердили — верификация на месте');
      assert.equal((await a.post('/bot/verification', { action: 'remove_confirm' })).status, 200);
      assert.equal((await a.get('/verify/me')).data.verified, null);
      assert.equal((await a.post('/bot/verification', { action: 'apply_submit', body: 'Я стример и автор модов, у меня большая аудитория в сообществе.' })).status, 403, 'повторно — только через владельца');
    });

    await t.test('юзернеймы: смена, редкость, рынок', async () => {
      assert.equal((await a.get('/username/check?name=bobbie')).data.available, false);
      const sh = (await a.get('/username/check?name=abc')).data; assert.equal(sh.tier, 'legendary'); assert.equal(sh.claimPrice, 500);
      assert.equal((await a.post('/username/change', { username: 'abc' })).status, 402, 'короткое имя — за GVAM');
      assert.equal((await a.post('/username/change', { username: 'bobbie' })).status, 409);
      assert.equal((await a.post('/username/change', { username: 'admin' })).status, 400, 'зарезервировано');
      assert.equal((await a.post('/username/change', { username: 'alice_new' })).status, 200);
      assert.equal((await a.get('/auth/me')).data.user.username, 'alice_new');
      assert.equal((await a.post('/username/change', { username: 'alice_new2' })).status, 429, 'не чаще раза в сутки');
      assert.equal((await c.post('/username/change', { username: 'alicia' })).status, 409, 'старое имя 7 дней закреплено за прежним владельцем');
      assert.equal((await new Client(srv).login('alicia')).status, 401, 'по старому имени уже не войти');
      // занять короткое имя за GVAM
      await credit(c, 2000);
      await c.post('/wallet/pin/reset', { password: 'Correct-Horse-9' });
      await srv.db.run('UPDATE wallet_security SET hold_until = NULL WHERE user_id = ?', [c.id]);
      await c.post('/wallet/pin', { pin: PIN, pin2: PIN });
      await srv.db.run(`UPDATE users SET username_changed_at = NULL WHERE id = ?`, [c.id]);
      const cl = await confirm(c, 'username_buy', { claim: 'neo' });
      assert.equal(cl.e.status, 200, JSON.stringify(cl.e.data));
      assert.equal((await c.get('/auth/me')).data.user.username, 'neo');
      // продажа имени
      const ls = await confirm(c, 'username_list', { price: 700 });
      assert.equal(ls.e.status, 200, JSON.stringify(ls.e.data));
      const lid = ls.e.data.result.id;
      assert.equal((await b.get('/username/market')).data.items.some((i) => i.username === 'neo' && i.tier === 'legendary'), true);
      await credit(b, 1000);
      const bb0 = await gvamBal(b);
      const buy = await confirm(b, 'username_buy', { listingId: lid });
      assert.equal(buy.e.status, 200, JSON.stringify(buy.e.data));
      assert.equal((await b.get('/auth/me')).data.user.username, 'neo');
      assert.equal((await c.get('/auth/me')).data.user.username, `user${c.id}`, 'у продавца временное имя');
      assert.equal(await gvamBal(b), bb0 - 700);
      await a.post('/wallet/pin', { pin: PIN, pin2: PIN });
      assert.equal((await confirm(a, 'username_buy', { listingId: lid })).p.status, 409, 'уже продано');
    });

    await t.test('фон профиля из NFT/цвета', async () => {
      assert.equal((await b.put('/me/cover', { kind: 'nft', ref: itemId, target: 'profile' })).status, 403, 'чужой NFT');
      assert.equal((await a.put('/me/cover', { kind: 'nft', ref: itemId, target: 'profile', pattern: true })).status, 200);
      assert.equal((await a.put('/me/cover', { kind: 'color', color: '#336699', color2: '#ff00aa', target: 'name' })).status, 200);
      const me = (await a.get('/auth/me')).data.user;
      assert.equal(me.cover.profile.ref, itemId); assert.equal(me.cover.name.kind, 'color');
      assert.equal((await b.get(`/users/${a.id}`)).data.user.cover.profile.kind, 'nft');
      assert.equal((await a.put('/me/cover', { kind: 'none', target: 'name' })).status, 200);
    });

    await t.test('поддержка: чат, роли, заметки', async () => {
      const th = await b.post('/support/threads', { subject: 'Не приходит бонус', body: 'Здравствуйте, бонус не пришёл' });
      assert.equal(th.status, 201);
      const id = th.data.id;
      assert.equal((await c.get(`/support/threads/${id}`)).status, 404, 'чужое обращение не видно');
      assert.equal((await b.get('/admin/support/threads')).status, 403);
      assert.equal((await owner.get('/admin/support/threads')).data.items.length, 1);
      assert.equal((await owner.post(`/admin/support/threads/${id}/messages`, { body: 'Внутренняя заметка', note: true })).status, 201);
      assert.equal((await owner.post(`/admin/support/threads/${id}/messages`, { body: 'Проверили, начислили' })).status, 201);
      const v = (await b.get(`/support/threads/${id}`)).data;
      assert.equal(v.messages.length, 2, 'заметки сотрудников пользователю не видны');
      assert.equal(v.thread.lastFrom, 'staff');
      assert.equal((await b.post(`/support/threads/${id}/messages`, { body: 'Спасибо!' })).status, 201);
      assert.equal((await b.post(`/support/threads/${id}/close`)).status, 200);
      assert.equal((await b.post(`/support/threads/${id}/messages`, { body: 'ещё' })).status, 409);
      assert.equal((await b.post('/support/threads', { subject: 'ab', body: 'x' })).status, 400);
    });

    await t.test('ключ восстановления вместо письма', async () => {
      const d = await mk('recoverme');
      assert.equal((await d.post('/account/recovery-key', { password: 'bad' })).status, 403);
      const k = (await d.post('/account/recovery-key', { password: 'Correct-Horse-9' })).data.key;
      assert.match(k, /^GV-[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
      const row = await srv.db.get('SELECT key_hash FROM account_recovery_keys WHERE user_id = ?', [d.id]);
      assert.ok(!row.key_hash.includes(k.replace(/-/g, '')), 'ключ хранится хешем');
      const anon = new Client(srv);
      assert.equal((await anon.post('/auth/recover', { username: 'recoverme', key: 'GV-AAAA-BBBB-CCCC-DDDD', password: 'Brand-New-Pass-55' })).status, 400);
      assert.equal((await anon.post('/auth/recover', { username: 'recoverme', key: k.toLowerCase(), password: 'Brand-New-Pass-55' })).status, 200);
      assert.equal((await d.get('/auth/me')).data.user, null, 'сеансы завершены');
      assert.equal((await new Client(srv).login('recoverme', 'Brand-New-Pass-55')).status, 200);
      assert.equal((await anon.post('/auth/recover', { username: 'nosuchuser', key: k, password: 'Brand-New-Pass-55' })).status, 400);
    });

    await t.test('генератор: честно «не подключён», загрузка, лимиты, чужие черновики', async () => {
      assert.equal((await a.get('/studio/generator')).status, 403);
      const st = (await owner.get('/studio/generator')).data;
      assert.equal(st.configured, false); assert.ok(st.note);
      assert.equal((await owner.post('/studio/generate', { prompt: 'лиса в неоне' })).status, 503);
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const up = await owner.req('POST', '/studio/images', png, { raw: true, headers: { 'Content-Type': 'application/octet-stream' } });
      assert.equal(up.status, 201, JSON.stringify(up.data));
      assert.equal((await owner.req('POST', '/studio/images', Buffer.from('not an image at all'), { raw: true })).status, 400, 'тип файла проверяется по содержимому');
      assert.equal((await a.get(`/studio/images/${up.data.id}`)).status, 404, 'чужая картинка недоступна');
      const dr = await owner.put('/studio/drafts', { kind: 'collection', title: 'Моя', payload: { name: 'x' } });
      assert.equal(dr.status, 200);
      assert.equal((await adminAsNft(dr.data.id)), 404, 'чужой черновик недоступен');
    });
    async function adminAsNft(id) {
      const adm2 = new Client(srv); await adm2.login('adminio');
      await srv.db.run(`INSERT INTO role_permissions (role, perm) SELECT 'administrator', 'nft.manage' WHERE NOT EXISTS (SELECT 1 FROM role_permissions WHERE role = 'administrator' AND perm = 'nft.manage')`);
      srv.app.locals.ctx.rbac.invalidate();
      return (await adm2.del(`/studio/drafts/${id}`)).status;
    }
  });
}
