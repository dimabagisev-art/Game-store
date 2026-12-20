import { h, toast, modal } from './ui.js';
import { t } from './i18n.js';
import { board, initialFen, piece } from './board.js';
import { chessSound } from './arena-live.js';
import * as api from './api.js';

const marks=()=>({
  '!!':t('Бриллиант'), '!':t('Матовая комбинация'), '★':t('Лучший ход'), '✓':t('Хороший ход'),
  '→':t('Единственный ход'), '?!':t('Неточность'), '?':t('Ошибка'), '??':t('Зевок'), '×':t('Упущенный мат'), '#':t('Мат'),
});
const button=(name,onclick,disabled=false)=>h('button',{class:'btn sec small',onclick,disabled},name);
const sub=text=>h('div',{class:'hint',text});
const number=i=>Math.floor(i/2)+1+(i%2?'… ':'. ');
const value=cp=>Math.abs(cp)===100000?'#':Math.abs(cp)>90000?(cp<0?'−':'+' )+'M'+(100000-Math.abs(cp)):(cp>0?'+':'')+(cp/100).toFixed(2);
const color=r=>r.mark==='!!'?'gem':r.mark==='?!'?'warn':r.legal?'bad':'good';

function exportPgn(game) {
  const moves=game.moves.map((m,i)=>i%2?m:(i/2+1)+'. '+m).join(' ');
  const pgn='[Event "Checkmate Arena"]\n[Result "'+game.result+'"]\n\n'+moves+' '+game.result+'\n';
  const url=URL.createObjectURL(new Blob([pgn],{type:'application/x-chess-pgn'}));
  h('a',{href:url,download:'checkmate-'+game.id+'.pgn'}).click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function analysisButton(game) {
  const launch=h('button',{class:'btn arena-cta analysis-launch',text:t('Разбор партии')});
  launch.onclick=async()=>{
    launch.disabled=true;
    launch.textContent=t('Анализируем ходы…');
    try {
      const data=await api.post('/games/'+game.id+'/analysis');
      if(launch.isConnected) display(game,data);
    } catch(e) { if(launch.isConnected) toast(e.message,{error:true}); }
    finally { launch.disabled=false; launch.textContent=t('Разбор партии'); }
  };
  return launch;
}
function display(game,{rows,accuracy,engine}) {
  const dictionary=marks();
  const pos=h('div',{class:'board-wrap'}), detail=h('div',{class:'match-details'});
  const graph=h('div',{class:'evaluation-graph','aria-label':t('Оценка за белых')});
  const select=h('select',{'aria-label':t('История ходов')});
  const metric=h('div',{class:'arena-metrics'},accuracy.map((n,i)=>h('div',null,piece(i?'k':'K'),
    h('b',{text:n==null?'—':n+'%'}),sub(i?t('Чёрные'):t('Белые')))));
  const myError=(r,i)=>r.legal && (i%2===0)===(game.color==='w');
  rows.forEach((r,i)=>{
    const title=number(i)+game.moves[i]+' '+r.mark+' · '+dictionary[r.mark]+' · '+value(r.cp);
    const bar=h('button',{title,'aria-label':title,onclick:()=>draw(i)});
    bar.style.setProperty('--score',(50+48*Math.tanh(r.cp/450))+'%');
    graph.append(bar);
    select.append(h('option',{value:i,text:title}));
  });
  select.onchange=()=>draw(Number(select.value));
  const content=h('div',{class:'match-grid arena-analysis'},pos,detail);
  modal({title:t('Разбор партии'),wide:true,body:content}).el.classList.add('analysis-window');
  function draw(i,practice=false) {
    const row=rows[i], move=game.replay[i], before=game.replay[i-1];
    const step=h('div',{class:'row sp'},button(t('Назад'),()=>draw(i-1),i===0),
      h('b',{text:(i+1)+' / '+rows.length}),button(t('Далее'),()=>draw(i+1),i===rows.length-1));
    const prompt=h('b',{role:'status',text:t('Найди лучший ход')});
    const grid=practice?board({fen:before?.fen||initialFen,legal:row.legal,color:i%2?'b':'w',check:before?.san.endsWith('+')},matches=>{
      if(!matches.includes(row.best)) { prompt.textContent=t('Попробуй другой ход.'); return; }
      if(matches.length>1) {
        const promote=modal({title:t('Превращение пешки'),body:h('div',{class:'promote-row'},matches.map(lan=>
          h('button',{onclick:()=>{ promote.close(); if(lan===row.best) solved(); else prompt.textContent=t('Попробуй другой ход.'); }},
            piece(i%2?lan[4]:lan[4].toUpperCase()))))});
        return;
      }
      solved();
      function solved() {
        chessSound('ok');
        toast(t('Верно!')+' '+row.san);
        draw(i);
      }
    }):board({fen:move.fen,color:game.color,last:move.lan,check:/[+#]$/.test(move.san)});
    if(!practice) grid.querySelector('[data-sq="'+move.lan.slice(2,4)+'"]').append(h('b',{
      class:'move-mark '+color(row),title:dictionary[row.mark],text:row.mark}));
    pos.replaceChildren(grid);
    select.value=String(i);
    for(const [index,bar] of Array.from(graph.children).entries()) bar.setAttribute('aria-pressed',String(index===i));
    if(practice) {
      detail.replaceChildren(prompt,sub(i%2?t('Чёрные'):t('Белые')),button(t('К разбору'),()=>draw(i)));
      return;
    }
    const next=rows.findIndex((r,j)=>j>i && myError(r,j));
    detail.replaceChildren(h('h3',{text:t('Точность')+' · '+engine}),metric,graph,step,select,
      h('div',{class:'review-note '+color(row)},h('b',{text:row.mark+'  '+dictionary[row.mark]}),
        sub(t('Оценка за белых')+' '+value(row.cp)),row.best!==move.lan?sub(t('Лучший ход')+' · '+row.san):null),
      row.legal?button(t('Переиграть ход'),()=>draw(i,true)):null,
      next>=0?button(t('Следующая ошибка'),()=>draw(next)):null,
      sub(t('Быстрая оценка Arena. Точность приблизительна.')),
      button(t('Скачать PGN'),()=>exportPgn(game)));
  }
  draw(Math.max(0,rows.findIndex(myError)));
}
