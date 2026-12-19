import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client, rnd } from './helpers.js';

// Экономика GVC и подарки: баланс только на сервере, никаких двойных списаний, отрицательного баланса и дублей подарков.
const L = { register: { windowMs: 60000, limit: 1000 }, login: { windowMs: 60000, limit: 1000 }, api: { windowMs: 60000, limit: 100000 } };

for (const kind of ['sqlite', 'pg']) {
  test(`экономика и подарки [${kind}]`, async (t) => {
    const srv = await startServer(kind, { limits: L });
    t.after(() => srv.close());
    const mk = async (n) => { const c = new Client(srv); const r = await c.register(n); c.id = r.data.user.id; return c; };
    const [a, b, c] = [await mk('alice'), await mk('bobby'), await mk('carol')];
    const owner = new Client(srv);
    assert.equal((await owner.login('admin@example.com', 'AdminPass-12345')).status, 200);
    owner.id = (await owner.get('/auth/me')).data.user.id;
    const wallet = async (x) => (await x.get('/wallet')).data;
    const rarityOrder = ['common', 'rare', 'epic', 'legendary', 'exclusive'];

    // --- кошелёк: приветственный бонус один раз
    assert.equal((await wallet(a)).balance, 100);
    assert.equal((await wallet(a)).balance, 100, 'повторный вход не даёт бонус второй раз');
    // ежедневный бонус: один раз в день
    const d1 = await a.post('/wallet/daily');
    assert.equal(d1.status, 200); assert.equal(d1.data.balance, 125);
    assert.equal((await a.post('/wallet/daily')).status, 409);
    assert.equal((await wallet(a)).balance, 125);
    // клиент не может «прислать» баланс
    assert.equal((await a.post('/wallet/credit', { amount: 999 })).status, 404);
    assert.equal((await a.post('/admin/economy/adjust', { userId: a.id, type: 'credit', amount: 999, reason: 'xx хочу' })).status, 403);

    // --- каталог: 5 редкостей, фильтры, закрытые подарки не видны
    const cat = (await a.get('/gifts')).data.items;
    assert.ok(cat.length >= 10);
    for (const r of rarityOrder.slice(0, 5)) assert.ok(cat.some((g) => g.rarity === r), `есть редкость ${r}`);
    assert.equal(cat.some((g) => g.slug === 'team-badge'), false, 'админский подарок скрыт');
    assert.ok((await a.get('/gifts?rarity=legendary')).data.items.every((g) => g.rarity === 'legendary'));
    assert.ok((await a.get('/gifts?free=1')).data.items.every((g) => g.price === 0));
    assert.ok((await a.get('/gifts?q=кофе')).data.items.some((g) => g.slug === 'coffee'));
    const G = Object.fromEntries(cat.map((g) => [g.slug, g]));

    // --- покупка и отправка
    const s1 = await a.post('/gifts/send', { toUserId: b.id, giftId: G.rose.id, message: 'Привет!', requestId: 'req-1' });
    assert.equal(s1.status, 201); assert.equal(s1.data.balance, 115);
    // повтор того же запроса — без второго списания и без второго подарка
    const s1b = await a.post('/gifts/send', { toUserId: b.id, giftId: G.rose.id, message: 'Привет!', requestId: 'req-1' });
    assert.equal(s1b.data.balance, 115); assert.equal(s1b.data.id, s1.data.id);
    assert.equal((await wallet(a)).balance, 115);
    assert.equal((await b.get('/gifts/mine')).data.items.length, 1);
    // недостаточно средств
    const big = await a.post('/gifts/send', { toUserId: b.id, giftId: G.crown.id, requestId: 'req-2' });
    assert.equal(big.status, 402);
    assert.equal((await wallet(a)).balance, 115, 'баланс не изменился');
    assert.equal((await b.get('/gifts/mine')).data.items.length, 1, 'подарок не выдан');
    // нельзя себе; нельзя несуществующий; сообщение слишком длинное
    assert.equal((await a.post('/gifts/send', { toUserId: a.id, giftId: G.rose.id })).status, 400);
    assert.equal((await a.post('/gifts/send', { toUserId: b.id, giftId: 99999 })).status, 404);
    assert.equal((await a.post('/gifts/send', { toUserId: b.id, giftId: G.rose.id, message: 'x'.repeat(500) })).status, 400);
    assert.equal((await a.post('/gifts/send', { toUserId: b.id, giftId: G.rose.id, amount: -5, price: 0 })).status, 201, 'цену клиент задать не может — берётся из каталога');
    assert.equal((await wallet(a)).balance, 105);

    // --- гонка: баланса хватает на 2 покупки из 6 одновременных
    const cx = await mk('racer');
    await wallet(cx); // 100
    await owner.post('/admin/economy/adjust', { userId: cx.id, type: 'debit', amount: 60, reason: 'Подготовка теста' }); // 40
    const race = await Promise.all(Array.from({ length: 6 }, (_, i) => cx.post('/gifts/send', { toUserId: b.id, giftId: G.rose.id, requestId: 'race-' + i })));
    assert.equal(race.filter((r) => r.status === 201).length, 4, '40 GVC = ровно 4 подарка по 10');
    assert.equal(race.filter((r) => r.status === 402).length, 2);
    assert.equal((await wallet(cx)).balance, 0, 'баланс не ушёл в минус');
    const txs = (await cx.get('/wallet/transactions')).data.items;
    assert.ok(txs.every((x) => x.balanceAfter >= 0));
    assert.ok(txs.some((x) => x.kind === 'purchase' && x.refType === 'user_gift'));

    // --- бесплатные подарки: суточный лимит
    let freeOk = 0;
    for (let i = 0; i < 7; i++) if ((await c.post('/gifts/send', { toUserId: b.id, giftId: G.smile.id, requestId: 'f' + i })).status === 201) freeOk++;
    assert.equal(freeOk, 5);

    // --- коллекция, скрытие в профиле, приватность
    const mine = (await b.get('/gifts/mine')).data.items;
    const roseGift = mine.find((g) => g.name === 'Роза' && g.message === 'Привет!');
    assert.equal(roseGift.senderId, a.id); assert.equal(roseGift.message, 'Привет!');
    assert.ok((await a.get(`/users/${b.id}/gifts`)).data.items.some((g) => g.id === roseGift.id), 'виден в профиле');
    assert.equal((await b.patch(`/gifts/mine/${roseGift.id}`, { hidden: true })).status, 200);
    assert.equal((await a.get(`/users/${b.id}/gifts`)).data.items.some((g) => g.id === roseGift.id), false, 'скрыт от других');
    assert.ok((await b.get('/gifts/mine')).data.items.some((g) => g.id === roseGift.id), 'у владельца остался');
    assert.equal((await a.patch(`/gifts/mine/${roseGift.id}`, { hidden: false })).status, 404, 'чужой подарок менять нельзя');
    await b.patch(`/gifts/mine/${roseGift.id}`, { hidden: false });
    await b.patch('/me/privacy', { profile: 'nobody' });
    const priv = (await a.get(`/users/${b.id}/gifts`)).data; assert.equal(priv.items.length, 0); assert.equal(priv.hiddenByPrivacy, true);
    await b.patch('/me/privacy', { profile: 'everyone' });

    // --- передача подарка: владелец меняется, дублей нет, чужой подарок передать нельзя
    assert.equal((await a.post(`/gifts/mine/${roseGift.id}/transfer`, { toUserId: c.id })).status, 404);
    const [t1, t2] = await Promise.all([
      b.post(`/gifts/mine/${roseGift.id}/transfer`, { toUserId: a.id, message: 'Верни' }),
      b.post(`/gifts/mine/${roseGift.id}/transfer`, { toUserId: c.id }),
    ]);
    assert.equal([t1.status, t2.status].filter((x) => x === 200).length, 1, 'ровно одна передача проходит');
    assert.ok([t1.status, t2.status].every((x) => [200, 404, 409].includes(x)));
    const hasIt = async (x) => (await x.get('/gifts/mine')).data.items.some((g) => g.id === roseGift.id);
    const holders = [await hasIt(a), await hasIt(b), await hasIt(c)].filter(Boolean).length;
    assert.equal(holders, 1, 'подарок принадлежит ровно одному пользователю');
    assert.equal(await hasIt(b), false);
    const tcount = await srv.db.get('SELECT COUNT(*) AS n FROM gift_transfers WHERE user_gift_id = ? AND kind = ?', [roseGift.id, 'transfer']);
    assert.equal(Number(tcount.n), 1, 'передача записана в журнал');

    // --- история отправленных/полученных
    const sent = (await a.get('/gifts/history?dir=sent')).data.items;
    assert.ok(sent.length >= 2); assert.ok(sent.every((x) => x.other));
    assert.ok((await b.get('/gifts/history?dir=received')).data.items.length >= 5);

    // --- в чате: подарки видны в ленте личного чата
    const conv = (await a.post('/conversations/dm', { userId: b.id })).data.conversation.id;
    const tl = (await a.get(`/conversations/${conv}/timeline`)).data;
    assert.ok(Array.isArray(tl.gifts));

    // --- админка: права, причина обязательна, журнал
    assert.equal((await a.get('/admin/economy/stats')).status, 403);
    assert.equal((await owner.post('/admin/economy/adjust', { userId: a.id, type: 'credit', amount: 50 })).status, 400, 'нужна причина');
    assert.equal((await owner.post('/admin/economy/adjust', { userId: a.id, type: 'credit', amount: -50, reason: 'тест отрицательной' })).status, 400);
    assert.equal((await owner.post('/admin/economy/adjust', { userId: a.id, type: 'credit', amount: 50.5, reason: 'дробная сумма' })).status, 400);
    const before = (await wallet(a)).balance;
    assert.equal((await owner.post('/admin/economy/adjust', { userId: a.id, type: 'credit', amount: 50, reason: 'Награда за турнир' })).status, 200);
    assert.equal((await wallet(a)).balance, before + 50);
    const over = await owner.post('/admin/economy/adjust', { userId: a.id, type: 'debit', amount: 100000, reason: 'Слишком много' });
    assert.equal(over.status, 402); assert.equal((await wallet(a)).balance, before + 50, 'списание свыше баланса отклонено');
    assert.equal((await owner.post('/admin/economy/adjust', { userId: owner.id, type: 'credit', amount: 1, reason: 'себе' })).status, 200, 'владелец может');
    const audit = await srv.db.all(`SELECT event, reason FROM audit_log WHERE event IN ('economy_credit', 'economy_debit')`);
    assert.ok(audit.some((x) => x.event === 'economy_credit' && x.reason === 'Награда за турнир'), 'операция в журнале с причиной');
    // уведомление пользователю
    assert.ok(((await a.get('/notices')).data.items || []).some((n) => n.kind === 'coins'));

    // роль «администратор» получает права из миграции/дефолтов, но не economy.settings
    const adm = await mk('adm1'); await owner.post(`/admin/users/${adm.id}/role`, { password: 'AdminPass-12345', role: 'administrator', reason: 'Назначение для теста' });
    assert.equal((await adm.get('/admin/economy/stats')).status, 200);
    assert.equal((await adm.post('/admin/economy/adjust', { userId: a.id, type: 'credit', amount: 5, reason: 'Бонус от админа' })).status, 200);
    assert.equal((await adm.post('/admin/economy/adjust', { userId: adm.id, type: 'credit', amount: 5, reason: 'себе нельзя' })).status, 403);
    assert.equal((await adm.put('/admin/economy/settings', { settings: { daily_bonus: 1 }, reason: 'хочу' })).status, 403);
    assert.equal((await owner.put('/admin/economy/settings', { settings: { daily_bonus: 30 }, reason: 'Настройка' })).status, 200);
    assert.equal((await owner.put('/admin/economy/settings', { settings: { daily_bonus: -1 }, reason: 'Плохо' })).status, 400);

    // переводы между пользователями по умолчанию выключены
    assert.equal((await a.post('/wallet/transfer', { toUserId: b.id, amount: 10 })).status, 403);
    await owner.put('/admin/economy/settings', { settings: { transfers_enabled: 1, transfer_max: 50 }, reason: 'Включаем переводы' });
    const ta = (await wallet(a)).balance, tb = (await wallet(b)).balance;
    assert.equal((await a.post('/wallet/transfer', { toUserId: b.id, amount: 20, requestId: 'tr1' })).status, 200);
    assert.equal((await a.post('/wallet/transfer', { toUserId: b.id, amount: 20, requestId: 'tr1' })).status, 200, 'повтор не дублирует');
    assert.equal((await wallet(a)).balance, ta - 20); assert.equal((await wallet(b)).balance, tb + 20);
    assert.equal((await a.post('/wallet/transfer', { toUserId: b.id, amount: 51 })).status, 400);
    assert.equal((await a.post('/wallet/transfer', { toUserId: a.id, amount: 5 })).status, 400);

    // сумма всех кошельков = начисления − списания (сохранение денежной массы)
    const sums = await srv.db.get('SELECT COALESCE(SUM(balance),0) AS b, COALESCE(SUM(total_earned),0) AS e, COALESCE(SUM(total_spent),0) AS s FROM user_wallets');
    assert.equal(Number(sums.b), Number(sums.e) - Number(sums.s));
    const neg = await srv.db.get('SELECT COUNT(*) AS n FROM user_wallets WHERE balance < 0'); assert.equal(Number(neg.n), 0);

    // --- каталог: админ создаёт, тираж, праздничное окно, выдача, изъятие, возврат
    const mkGift = await owner.post('/admin/gifts', { name: 'Тест-приз', description: 'Для теста', rarity: 'epic', price: 10, art: '🧪', anim: 'shine', stockLimit: 2 });
    assert.equal(mkGift.status, 201);
    const gid = mkGift.data.gift.id;
    assert.equal((await a.post('/admin/gifts', { name: 'Взлом', price: 0 })).status, 403);
    assert.equal((await owner.post('/admin/gifts', { name: 'Плохая цена', price: -5 })).status, 400);
    const ok1 = await a.post('/gifts/send', { toUserId: b.id, giftId: gid, requestId: 'st1' });
    const ok2 = await a.post('/gifts/send', { toUserId: c.id, giftId: gid, requestId: 'st2' });
    const out = await a.post('/gifts/send', { toUserId: b.id, giftId: gid, requestId: 'st3' });
    assert.deepEqual([ok1.status, ok2.status, out.status], [201, 201, 404], 'тираж ограничен (распроданный подарок недоступен)');
    // возврат покупки: GVC возвращаются один раз, подарок изымается
    const purchase = (await a.get('/wallet/transactions?kind=purchase')).data.items.find((x) => x.reason?.includes('Тест-приз'));
    const bal0 = (await wallet(a)).balance;
    assert.equal((await owner.post('/admin/economy/refund', { txId: purchase.id, reason: 'Ошибочная покупка' })).status, 200);
    assert.equal((await wallet(a)).balance, bal0 + 10);
    assert.equal((await owner.post('/admin/economy/refund', { txId: purchase.id, reason: 'Ещё раз' })).status, 409, 'второй возврат невозможен');
    assert.equal((await wallet(a)).balance, bal0 + 10);
    assert.equal((await c.get('/gifts/mine')).data.items.some((g) => g.name === 'Тест-приз'), false, 'подарок изъят при возврате');
    // выдача админского подарка
    const badge = (await owner.get('/admin/gifts')).data.items.find((g) => g.slug === 'team-badge');
    assert.equal((await owner.post('/admin/gifts/grant', { userId: b.id, giftId: badge.id, reason: 'Награда команде' })).status, 201);
    const bd = (await b.get('/gifts/mine')).data.items.find((g) => g.name.includes('Знак'));
    assert.ok(bd); assert.equal(bd.source, 'admin');
    assert.equal((await owner.post('/admin/gifts/revoke', { userGiftId: bd.id, reason: 'Ошибочная выдача' })).status, 200);
    assert.equal((await b.get('/gifts/mine')).data.items.some((g) => g.id === bd.id), false);
    // изображение: только настоящие картинки
    assert.equal((await owner.req('PUT', `/admin/gifts/${gid}/image`, Buffer.from('<script>'), { raw: true })).status, 400);
    // подарок с владельцами удалить нельзя, только отключить
    assert.equal((await owner.del(`/admin/gifts/${gid}`)).status, 409);
    assert.equal((await owner.put(`/admin/gifts/${gid}`, { enabled: false })).status, 200);
    assert.equal((await a.get('/gifts')).data.items.some((g) => g.id === gid), false, 'отключённый скрыт из каталога');
    // отключённая экономика
    await owner.put('/admin/economy/settings', { settings: { enabled: 0 }, reason: 'Техработы' });
    assert.equal((await a.post('/gifts/send', { toUserId: b.id, giftId: G.rose.id })).status, 503);
    await owner.put('/admin/economy/settings', { settings: { enabled: 1 }, reason: 'Готово' });

    // --- статистика и подозрительные операции
    const st = (await owner.get('/admin/economy/stats')).data;
    assert.ok(st.supply > 0 && st.giftsSent >= 10 && st.topGifts.length);
    const sus = (await owner.get('/admin/economy/suspicious')).data;
    assert.ok(Array.isArray(sus.large) && Array.isArray(sus.burst) && Array.isArray(sus.loops));
    const hist = (await owner.get(`/admin/economy/transactions?userId=${a.id}`)).data;
    assert.ok(hist.total > 3 && hist.items.every((x) => x.userId === a.id));
    assert.ok((await owner.get('/admin/gifts/history')).data.items.length > 5);
    // журнал аудита по-прежнему цел
    const chain = (await owner.get('/admin/audit/verify')).data;
    if (chain && 'ok' in chain) assert.equal(chain.ok, true);
  });
}
