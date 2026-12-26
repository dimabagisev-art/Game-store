// Original board artwork. FEN and the legal moves both come from the match server.
import { h } from './ui.js';
import { t } from './i18n.js';

export const initialFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const shapes = {
  p: ['M15 37 Q21 31 21 24 A8 8 0 1 1 29 24 Q29 31 35 37 Z', 'M18 33H32'],
  r: ['M14 37L17 20 12 17V8H18V13H22V8H28V13H32V8H38V17L33 20 36 37Z', 'M17 20H33M16 33H34'],
  n: ['M10 37C10 30 14 26 22 22L13 25 7 21 15 11 21 10 19 4 28 8C39 11 41 26 38 37Z', 'M18 15L20 14M19 36C19 31 34 26 28 17M10 20H11'],
  b: ['M12 37Q22 32 19 28C8 18 21 13 25 6Q43 21 31 28Q28 32 38 37Z', 'M19 28H31M28 12L23 20'],
  q: ['M14 37L7 13 18 22 17 9 25 22 33 9 32 22 43 13 36 37Z', 'M14 32Q25 29 36 32M17 8V7M33 8V7M7 12V11M43 12V11'],
  k: ['M14 37C13 30 4 22 12 16Q17 12 25 18Q33 12 38 16C46 22 37 30 36 37Z', 'M25 4V24M19 9H31M13 32Q25 28 37 32'],
};
let serial=0;
export function piece(letter) {
  const [shape, lines] = shapes[letter.toLowerCase()];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'chess-piece ' + (letter === letter.toUpperCase() ? 'ivory' : 'onyx'));
  svg.setAttribute('viewBox', '0 0 50 50');
  svg.setAttribute('aria-hidden', 'true');
  const ns=svg.namespaceURI;
  const ivory=letter===letter.toUpperCase();
  const gradient=document.createElementNS(ns,'linearGradient');
  gradient.id='stone-'+(++serial);
  gradient.setAttribute('x2','90%');
  gradient.setAttribute('y2','35%');
  const colors=ivory?['#e1c29a','#fffdf3','#fff4da','#c49c78']:['#17202f','#506078','#29374b','#111928'];
  colors.forEach((color,i)=>{
    const stop=document.createElementNS(ns,'stop');
    stop.setAttribute('offset',[0,.29,.62,1][i]);
    stop.setAttribute('stop-color',color);
    gradient.append(stop);
  });
  svg.append(gradient);
  for (const d of [shape, 'M14 36Q25 34 36 36L40 41Q42 45 37 45H13Q8 45 10 41Z', lines]) {
    const p = document.createElementNS(svg.namespaceURI, 'path');
    p.setAttribute('d', d);
    if (d === lines) p.setAttribute('fill', 'none');
    else p.style.fill='url(#'+gradient.id+')';
    svg.append(p);
  }
  return svg;
}

export function board({ fen, color, last, check, legal = [] }, choose) {
  const [placement, turn] = fen.split(' ');
  const chars = placement.replaceAll('/', '').replace(/\d/g, d => '.'.repeat(Number(d)));
  const cells = new Map();
  const castle = /^e[18][cg][18]$/.test(last) && chars[(8-Number(last[3]))*8+last.charCodeAt(2)-97]?.toLowerCase()==='k';
  const rook = castle ? (last[2]==='g' ? 'h'+last[1]+'f'+last[1] : 'a'+last[1]+'d'+last[1]) : null;
  const grid = h('div', { class: 'chess-board', 'aria-label': t('Шахматы') });
  const names = { k:t('Король'), q:t('Ферзь'), r:t('Ладья'), b:t('Слон'), n:t('Конь'), p:t('Пешка') };
  let selected;
  function select(sq) {
    const matches = legal.filter(m => m.slice(0,4) === selected + sq);
    if (matches.length) return choose(matches);
    selected = selected !== sq && legal.some(m => m.startsWith(sq)) ? sq : null;
    for (const [key, cell] of cells) {
      cell.classList.toggle('picked', selected === key);
      cell.classList.toggle('target', !!selected && legal.some(m => m.slice(0,4) === selected + key));
    }
  }
  for (let i = 0; i < 64; i++) {
    const n = color === 'b' ? 63 - i : i;
    const file = 'abcdefgh'[n % 8], rank = 8 - Math.floor(n / 8), sq = file + rank;
    const letter = chars[n], occupied = letter !== '.';
    const label = occupied ? sq + ' · ' + (letter === letter.toUpperCase() ? t('Белые') : t('Чёрные')) + ' · ' + names[letter.toLowerCase()] : sq;
    const cell = h(choose ? 'button' : 'div', { class: 'chess-cell', 'aria-label': label, dataset: { sq },
      onclick: choose ? () => select(sq) : null, tabindex: !choose || !legal.length ? -1 : 0 });
    if ((n % 8 + Math.floor(n / 8)) % 2) cell.classList.add('dark-square');
    if (last && [last.slice(0, 2), last.slice(2,4)].includes(sq)) cell.classList.add('last');
    if (check && letter === (turn === 'w' ? 'K' : 'k')) cell.classList.add('check');
    if (occupied) {
      const fig = piece(letter);
      const shift = rook?.slice(2,4)===sq ? rook : last;
      if (shift?.slice(2,4) === sq) {
        const dir = color === 'b' ? -1 : 1;
        fig.style.setProperty('--dx', (shift.charCodeAt(0)-file.charCodeAt(0))*dir*100 + '%');
        fig.style.setProperty('--dy', (rank-Number(shift[1]))*dir*100 + '%');
        fig.classList.add('land');
        if(letter.toLowerCase()==='n') fig.classList.add('leap');
      }
      cell.append(fig);
    }
    if (i % 8 === 0) cell.append(h('small', { class:'rank', text:rank }));
    if (i >= 56) cell.append(h('small', { class:'file', text:file }));
    grid.append(cell);
    cells.set(sq,cell);
  }
  return grid;
}
