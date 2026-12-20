import { h } from './ui.js';
import { t } from './i18n.js';
import { board, initialFen } from './board.js';

// Only the server's immutable snapshots. Scrubbing never submits a move or changes a clock.
export function replay(moves, color = 'w') {
  const preview=h('div',{class:'review-position'}), step=h('b',{'aria-live':'polite'});
  let index=moves.length;
  const button=(text,delta)=>h('button',{class:'btn small sec',onclick:()=>draw(index+delta)},text);
  const prev=button(t('Назад'),-1), next=button(t('Далее'),1);
  const scrub=h('input',{type:'range',min:0,max:moves.length,value:index,'aria-label':t('История ходов'),oninput:()=>draw(Number(scrub.value))});
  function draw(n) {
    index=n; scrub.value=n;
    const move=moves[n-1];
    preview.replaceChildren(board({fen:move?.fen || initialFen,color,last:move?.lan,check:/[+#]$/.test(move?.san)}));
    step.textContent=move ? `${n}/${moves.length} · ${move.san} · ${(move.ms/1000).toFixed(1)} ${t('с')}` : t('Начальная позиция');
    prev.disabled=!n; next.disabled=n>=moves.length;
  }
  draw(index);
  return { preview, go:n=>draw(Math.max(0,Math.min(n,moves.length))), controls:h('div',{class:'replay-controls'},scrub,h('div',{class:'row sp'},prev,step,next)) };
}
