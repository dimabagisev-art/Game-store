import test from 'node:test';
import assert from 'node:assert/strict';
import { update, settle, inflate, startFor, expected, isProvisional, START_RATING, START_RD, MIN_RD, MIN_RATING } from '../server/glicko.js';
import { standings } from '../server/chess-league.js';
import { startServer } from './helpers.js';

test('Glicko: пример из статьи Глиикмана (1464.1 / 151.4)', () => {
  const r = update({ rating: 1500, rd: 200 }, [{ rating: 1400, rd: 30, score: 1 }, { rating: 1550, rd: 100, score: 0 }, { rating: 1700, rd: 300, score: 0 }]);
  assert.equal(r.rating.toFixed(1), '1464.1'); assert.equal(r.rd.toFixed(1), '151.4');
});
test('Glicko: новичок двигается быстро, опытный — медленно; победа повышает, поражение понижает', () => {
  const [n1, n2] = settle({ rating: 1200, rd: 350 }, { rating: 1200, rd: 350 }, 1);
  const [v1, v2] = settle({ rating: 1500, rd: 50 }, { rating: 1500, rd: 50 }, 1);
  assert.ok(n1.rating - 1200 > 100 && 1200 - n2.rating > 100);
  assert.ok(v1.rating - 1500 < 10 && v1.rating > 1500 && v2.rating < 1500);
  assert.ok(n1.rd < 350 && v1.rd >= MIN_RD);
  const [d1, d2] = settle({ rating: 1400, rd: 80 }, { rating: 1600, rd: 80 }, 0.5);
  assert.ok(d1.rating > 1400 && d2.rating < 1600, 'ничья со старшим повышает слабого');
});
test('Glicko: сильный соперник с неопределённым рейтингом влияет слабее; рейтинг не опускается ниже пола', () => {
  const sure = update({ rating: 1500, rd: 60 }, [{ rating: 1500, rd: 40, score: 0 }]).rating;
  const unsure = update({ rating: 1500, rd: 60 }, [{ rating: 1500, rd: 350, score: 0 }]).rating;
  assert.ok(1500 - unsure < 1500 - sure);
  const [low] = settle({ rating: 105, rd: 350 }, { rating: 105, rd: 50 }, 0);
  assert.equal(low.rating, MIN_RATING);
});
test('Glicko: простой повышает RD (не выше 350), активность его снижает', () => {
  assert.equal(inflate(60, 0), 60);
  assert.ok(inflate(60, 30) > 60); assert.ok(inflate(60, 30) < inflate(60, 200));
  assert.equal(inflate(340, 5000), START_RD);
  assert.ok(!isProvisional(60) && isProvisional(250));
  assert.ok(expected(1700, 1500, 50) > 0.7);
});
test('новый контроль времени стартует с ближайшего по скорости рейтинга, ежедневные — нет', () => {
  const rec = { bullet: { rating: 900, games: 0 }, blitz: { rating: 1431.6, games: 12 }, rapid: { rating: 1000, games: 3 }, daily: { rating: 1700, games: 20 } };
  assert.deepEqual(startFor('rapid', rec), { rating: 1432, rd: 250 });
  assert.deepEqual(startFor('bullet', rec), { rating: 1432, rd: 250 });
  assert.deepEqual(startFor('daily', rec), { rating: START_RATING, rd: START_RD });
  assert.deepEqual(startFor('blitz', { rapid: { rating: 1111, games: 2 }, bullet: { rating: 1, games: 0 } }), { rating: 1111, rd: 250 });
  assert.deepEqual(startFor('blitz', {}), { rating: START_RATING, rd: START_RD });
});

for (const kind of ['sqlite', 'pg']) {
  test(`рейтинги в базе: старые строки Elo читаются, простой повышает RD, новичок — «оценочный» [${kind}]`, async (t) => {
    const srv = await startServer(kind);
    t.after(() => srv.close());
    const { db } = srv;
    const mk = async (n) => (await db.get("INSERT INTO users (username, username_lc, display_name, created_at) VALUES (?, ?, ?, ?) RETURNING id", [n, n, n, new Date().toISOString()])).id;
    const old = await mk('olduser'), fresh = await mk('freshuser');
    // строка, как её создавала версия 1.6–1.7 (без rating/rd)
    await db.run("INSERT INTO chess_ratings (user_id, pool, elo, wins, losses, draws) VALUES (?, 'blitz', 1337, 5, 3, 0)", [old]);
    const s = await standings(db, old);
    assert.equal(s.blitz.elo, 1337); assert.equal(s.blitz.provisional, true, 'RD по умолчанию 350, пока миграция не пересчитала');
    assert.equal(s.rapid.elo, 1337, 'рапид стартует от блица'); assert.equal(s.rapid.rd, 250);
    assert.equal(s.daily.elo, 1200);
    const f = await standings(db, fresh);
    assert.deepEqual(f.blitz, { elo: 1200, rd: 350, provisional: true, peak: null, wins: 0, losses: 0, draws: 0 });
    // опытный игрок с давним последним матчем: RD растёт при показе
    await db.run("INSERT INTO chess_ratings (user_id, pool, elo, rating, rd, last_game_at, peak, wins, losses, draws) VALUES (?, 'rapid', 1500, 1500.4, 50, ?, 1550, 40, 40, 5)", [fresh, new Date(Date.now() - 120 * 86400000).toISOString()]);
    const g = await standings(db, fresh);
    assert.equal(g.rapid.elo, 1500); assert.equal(g.rapid.peak, 1550); assert.ok(g.rapid.rd > 200 && g.rapid.provisional);
  });
}
