// Рейтинг в стиле chess.com: Glicko (Mark Glickman, 1995). Кроме числа хранится «неопределённость» RD:
// у новичка она велика и рейтинг быстро подстраивается, после многих партий RD падает, при долгом простое снова растёт.
// Формулы открыты (glicko.net/glicko/glicko.pdf). Это не копия закрытой реализации chess.com, а тот же принцип.
export const START_RATING = 1200;
export const START_RD = 350;
export const MIN_RD = 45;
export const MIN_RATING = 100;
export const PROVISIONAL_RD = 110;
const Q = Math.LN10 / 400;
const C = Math.sqrt((START_RD ** 2 - 50 ** 2) / 100); // RD вырастает с 50 до 350 примерно за 100 дней без партий

const g = (rd) => 1 / Math.sqrt(1 + (3 * Q * Q * rd * rd) / (Math.PI * Math.PI));
export const expected = (r, ro, rdo) => 1 / (1 + 10 ** (-g(rdo) * (r - ro) / 400));

/** RD с учётом простоя: чем дольше не играли, тем менее уверенно «знаем» рейтинг. */
export function inflate(rd, days) {
  if (!(days > 0)) return Math.min(START_RD, Math.max(MIN_RD, rd));
  return Math.min(START_RD, Math.max(MIN_RD, Math.sqrt(rd * rd + C * C * days)));
}

/** Один рейтинговый период: игрок {rating, rd} против списка {rating, rd, score}. */
export function update({ rating, rd }, games) {
  if (!games.length) return { rating, rd };
  let d2inv = 0, sum = 0;
  for (const o of games) {
    const go = g(o.rd), E = expected(rating, o.rating, o.rd);
    d2inv += Q * Q * go * go * E * (1 - E);
    sum += go * (o.score - E);
  }
  const denom = 1 / (rd * rd) + d2inv;
  return { rating: rating + (Q / denom) * sum, rd: Math.max(MIN_RD, Math.sqrt(1 / denom)) };
}

export const isProvisional = (rd) => rd > PROVISIONAL_RD;

/**
 * Партия двух игроков: обновляем обоих по значениям ДО партии (как требует метод).
 * score — результат первого игрока (1, 0.5, 0). Возвращает новые {rating, rd} для обоих.
 */
export function settle(a, b, score) {
  const na = update(a, [{ rating: b.rating, rd: b.rd, score }]);
  const nb = update(b, [{ rating: a.rating, rd: a.rd, score: 1 - score }]);
  for (const n of [na, nb]) n.rating = Math.max(MIN_RATING, n.rating);
  return [na, nb];
}

/** Ближайший по скорости рейтинг для нового контроля времени (как на chess.com: блиц → рапид → пуля). Ежедневные и задачи не наследуют. */
const NEAREST = { bullet: ['blitz', 'rapid'], blitz: ['rapid', 'bullet'], rapid: ['blitz', 'bullet'] };
export function startFor(pool, records) {
  for (const p of NEAREST[pool] || []) {
    const r = records[p];
    if (r && r.games > 0) return { rating: Math.round(r.rating), rd: 250 };
  }
  return { rating: START_RATING, rd: START_RD };
}
