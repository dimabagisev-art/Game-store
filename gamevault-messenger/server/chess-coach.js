import { Chess } from 'chess.js';

// Small, bounded heuristics for casual play. Never run analysis on a multiplayer position.
export const bots = ['pip', 'fox', 'atlas', 'lynx'];
export const coaches = ['takt', 'mira', 'riff'];
const value = { p:1, n:3, b:3.2, r:5, q:9, k:0 };
const other = c => c === 'w' ? 'b' : 'w';
const about = m => m.san.endsWith('#') ? 'mate' : m.promotion ? 'promote'
  : m.san.startsWith('O-O') ? 'castle' : m.captured ? 'capture' : m.san.endsWith('+') ? 'check'
  : /^[de][45]$/.test(m.to) ? 'center' : /^[bn]$/.test(m.piece) && /[18]$/.test(m.from) ? 'develop' : 'space';

function rank(chess, style) {
  const moves = chess.moves({ verbose:true });
  const noise = { pip:2.1, fox:0.62, atlas:0.42, lynx:0.12, guide:0 }[style];
  for (const m of moves) {
    const after = new Chess(m.after);
    let score = (value[m.captured] || 0) + (value[m.promotion] || 0) + Math.random()*noise;
    if (after.isAttacked(m.to, other(m.color))) {
      const risk = after.isAttacked(m.to,m.color) ? 0.3 : 1;
      score -= value[m.promotion || m.piece]*risk*(style === 'pip' ? 0.15 : style === 'fox' ? 0.6 : 1);
    }
    if (m.san.endsWith('+')) score += style === 'fox' ? 1.35 : 0.36;
    if (m.san.startsWith('O-O')) score += style === 'atlas' ? 2.2 : 1.2;
    if (about(m) === 'develop') score += 0.46;
    if (/^[c-f][3-6]$/.test(m.to)) score += 0.3;
    if (about(m) === 'center') score += 0.45;
    if (style === 'atlas' && after.isAttacked(m.to,m.color)) score += 0.52;
    m.grade = m.san.endsWith('#') ? 10000 : score;
  }
  return moves.sort((a,b)=>b.grade-a.grade);
}
export function botMove(chess, style) {
  const moves = rank(chess,style);
  const lapse = { pip:0.54, fox:0.16, atlas:0.08, lynx:0 }[style];
  if (Math.random() < lapse) {
    const breadth=style==='pip' ? moves.length : Math.min(6,moves.length);
    return moves[Math.floor(Math.random()*breadth)];
  }
  if (style !== 'lynx' || moves[0].grade > 1000) return moves[0];
  // Inspect the opponent's immediate checks and captures for at most four candidates.
  const finalists = moves.slice(0,4);
  for (const m of finalists) {
    const replies = new Chess(m.after).moves({verbose:true});
    const threat = Math.max(0,...replies.map(r=>r.san.endsWith('#') ? 1000 :
      (value[r.captured] || 0) + (value[r.promotion] || 0) + (r.san.endsWith('+') ? 0.35 : 0)));
    m.grade -= threat;
  }
  return finalists.sort((a,b)=>b.grade-a.grade)[0];
}
export function guidance(chess, coach) {
  const ranked = rank(chess,'guide');
  const best = ranked[0];
  const theme = coach === 'mira' ? ['castle','develop','center'] : coach === 'riff' ? ['capture','check','promote'] : [];
  const pick = ranked.find(m=>m.grade >= best.grade-0.35 && theme.includes(about(m))) || best;
  return { lan:pick.lan, san:pick.san, idea:chess.isCheck() && about(pick) !== 'mate' ? 'escape' : about(pick) };
}
export function pairSummary(pair) {
  const [mine, reply] = pair;
  return { line: pair.map(m=>m.san).join(' '), fen:reply.fen, last:reply.lan,
    change:(mine.gain || 0)-(reply.gain || 0), check:/[+#]$/.test(reply.san) };
}
export const gain = m => Math.round((value[m.captured] || 0) + (m.promotion ? value[m.promotion]-1 : 0));
