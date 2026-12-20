import { S, prefs } from './state.js';
import { h, toast, icon, confirmBox } from './ui.js';
import { t } from './i18n.js';
import { board, piece } from './board.js';
import { portrait } from './arena-portraits.js';
import { chessSound } from './arena-live.js';
import * as api from './api.js';

const lessons=()=>({
  intro:[t('Первые четыре хода'),t('Основы'),'K',t('Займи центр пешкой, выведи коня и слона. Для рокировки перемести короля с e1 на g1.')],
  passant:[t('Взятие на проходе'),t('Основы'),'P',t('Чёрные только что сыграли d7–d5. Сразу возьми эту пешку на d6. Позже право исчезнет.')],
  fork:[t('Вилка конём'),t('Тактика'),'N',t('Дай шах с c7. После отхода короля забери ладью на a8.')],
  alien:[t('Гамбит пришельца'),'Witty Alien','N',t('В защите Каро-Канн белые жертвуют коня на f7, чтобы выманить короля. Это рискованная атака. Быстро подключай второго коня.')],
  king:[t('Королевский гамбит'),t('Магнус Карлсен — Ван Юэ, 2010'),'K',t('Карлсен предлагает пешку f4. После встречного удара d5 он развивает фигуры с темпом и рокирует.')],
  vienna:[t('Венский гамбит'),'GothamChess · IM Levy Rozman','P',t('Сначала конь выходит на c3. Если соперник принимает жертву на f4, пешка e5 теснит коня f6.')],
  stafford:[t('Гамбит Стаффорда'),'IM Eric Rosen','b',t('Играешь чёрными. Открой диагональ слону взятием dxc6. В этом варианте жадное взятие ферзя белыми ведёт к мату.')],
  evans:[t('Гамбит Эванса'),t('Итальянская партия'),'B',t('Пешка b4 отвлекает слона. Сыграй c3 с нападением на слона и строй центр ходом d4.')],
  queen:[t('Ферзевый гамбит'),t('Закрытая игра'),'Q',t('Предложи пешку c4, чтобы отвлечь пешку d5. Здесь чёрные укрепят центр ходом e6.')],
  danish:[t('Северный гамбит'),t('Открытая игра'),'B',t('Белые отдают две пешки ради быстрых слонов на c4 и b2. Обрати внимание на их диагонали.')],
});
const sub=text=>h('div',{class:'hint',text});
const button=(text,onclick,kind='sec')=>h('button',{class:'btn '+kind,onclick},text);

export async function schoolPage(host,page,alive,back,elo) {
  const puzzles=page==='puzzle', book=lessons();
  const daily=id=>id.startsWith('day-');
  const label=item=>daily(item.id)?t('Задача дня'):item.difficulty?t('Мат в один ход')+' · '+item.id.slice(5):book[item.id][0];
  const side=s=>s==='w'?t('Белые'):t('Чёрные');
  const loading=h('div',{class:'spinner'});
  host.append(loading);
  let list;
  try {
    const data=await api.get('/games/school');
    if(!alive()) return;
    list=data.filter(d=>!!book[d.id]!==puzzles);
  } catch(e) {
    if(alive()) host.replaceChildren(sub(e.message),button(t('Повторить'),back));
    return;
  }
  const solved=list.filter(d=>d.solved).length;
  const next=list.find(item=>!item.solved)||list[0];
  const progress=h('progress',{value:solved,max:list.length});
  const cards=h('div',{class:'school-cards'});
  host.replaceChildren(h('div',{class:'school-overview'},portrait(puzzles?'riff':'mira'),
    h('div',null,h('h3',{text:puzzles?t('Тактика')+' · '+elo+' Elo':t('Школа шахмат')}),progress,
      h('span',{text:solved+' / '+list.length})),
    button(t('Продолжить'),()=>practice(next),'arena-cta')),
    puzzles?button(t('Спринт · 60 секунд без рейтинга'),()=>sprint()):null,
    sub(puzzles?t('Задача дня одна для всех, без рейтинга. В остальных учитывается только первая попытка без помощи.')
      :t('Разыграй учебный вариант на доске. Соперник отвечает сам. Прогресс сохраняется.')),cards);
  for(const [i,item] of list.entries()) {
    const theme=book[item.id];
    const note=daily(item.id)?item.id.slice(4)+' UTC':item.difficulty?item.difficulty+' Elo · '+side(item.color):theme[1];
    const progress=item.solved?'✓':item.progress?item.progress+'/'+item.count:'';
    cards.append(h('button',{class:'school-item'+(daily(item.id)?' day-card':''),dataset:{drill:item.id},onclick:()=>practice(item)},
      h('span',{class:'school-icon'},daily(item.id)?portrait('takt'):piece(theme?.[2]||'NRQB'[i%4])),
      h('span',null,h('b',{text:label(item)}),h('small',{text:note})),h('strong',{text:progress}),icon('fwd')));
  }

  let busy=false;
  async function sprint() {
    if(busy || !alive()) return;
    busy=true;
    let tasks;
    try { tasks=await api.get('/games/school/sprint'); }
    catch(e) { if(alive()) toast(e.message,{error:true}); return; }
    finally { busy=false; }
    if(!alive()) return;
    for(let i=tasks.length-1;i>0;i--) {
      const j=Math.floor(Math.random()*(i+1));
      [tasks[i],tasks[j]]=[tasks[j],tasks[i]];
    }
    const key='chess.sprint.'+S.me.id;
    const previous=Number(prefs.get(key,'0'))||0;
    const clock=h('strong',{class:'arc-clock',text:'1:00'});
    const count=h('b'), grid=h('div',{class:'board-wrap'}), status=h('div',{role:'status'});
    const bar=h('progress',{max:60,value:60});
    const wrapper=h('div',{class:'match-grid study-board sprint-board'},grid,
      h('div',{class:'match-details'},h('div',{class:'row sp'},count,clock),bar,
        h('h3',{text:t('Мат в один ход')}),status,sub(t('Рекорд на устройстве · {n}',{n:previous})),
        button(t('К заданиям'),back)));
    host.replaceChildren(wrapper);
    host.closest('.modal-b').scrollTop=0;
    const end=performance.now()+60000;
    let solved=0,index=0;
    const timer=setInterval(tick,200);
    function tick() {
      if(!alive() || !wrapper.isConnected) { clearInterval(timer); return false; }
      const seconds=Math.max(0,Math.ceil((end-performance.now())/1000));
      bar.value=seconds;
      clock.textContent=seconds===60?'1:00':'0:'+String(seconds).padStart(2,'0');
      if(seconds && index<tasks.length) return true;
      clearInterval(timer);
      prefs.set(key,String(Math.max(previous,solved)));
      host.replaceChildren(h('div',{class:'arc-options stack'},portrait('riff'),
        h('h2',{text:t('Решено за минуту · {n}',{n:solved})}),
        sub(t('Рекорд на устройстве · {n}',{n:Math.max(previous,solved)})),
        button(t('Ещё раз'),sprint,'arena-cta'),button(t('К заданиям'),back)));
      return false;
    }
    function draw() {
      if(!tick()) return;
      const task=tasks[index];
      count.textContent=solved+' / '+tasks.length;
      status.textContent=side(task.color)+' · '+t('Твой ход');
      grid.replaceChildren(board(task,choices=>{
        if(!tick() || task!==tasks[index]) return;
        const good=choices.includes(task.answer);
        if(good) solved++;
        index++;
        chessSound(good?'ok':'error');
        if(!good) toast(t('Лучший ход')+' · '+task.answer.slice(0,2)+' → '+task.answer.slice(2));
        draw();
      }));
    }
    draw();
  }

  async function practice(item,action='open',version,move) {
    if(!alive() || busy) return;
    busy=true;
    host.setAttribute('aria-busy','true');
    try {
      const d=await api.post('/games/school/'+item.id,{action,version,move});
      if(!alive()) return;
      if(action==='play') chessSound(d.correct?(d.complete?'chessWin':'chessMove'):'error');
      if(action==='open') host.closest('.modal-b').scrollTop=0;
      const run=(action,move)=>practice(item,action,d.version,move);
      const pos=board(d,d.complete?null:matches=>run('play',matches[0]));
      if(d.hint) for(const sq of [d.hint.slice(0,2),d.hint.slice(2,4)]) pos.querySelector('[data-sq="'+sq+'"]').classList.add('coach-square');
      const coaching=puzzles ? t('Найди ход, после которого у короля нет спасения.') : book[item.id][3];
      const message=d.complete?t('Верно!'):d.correct===false?t('Попробуй другой ход.'):side(d.color)+' · '+t('Твой ход');
      const note=d.delta!=null?'Elo '+(d.delta>0?'+':'')+d.delta:d.helped&&d.difficulty?t('Тренировка без рейтинга'):'';
      const hint=button(t('Показать ход'),async()=>{
        if(d.difficulty && !d.scored && !await confirmBox(t('Показать ход'),t('С подсказкой эта задача больше не меняет рейтинг.'))) return;
        run('hint');
      });
      const follow=list[list.indexOf(item)+1];
      const panel=h('div',{class:'match-details'},h('h2',{text:label(item)}),
        sub(puzzles?(daily(item.id)?item.id.slice(4)+' UTC':d.difficulty+' Elo'):book[d.id][1]),
        h('progress',{value:d.progress,max:d.count}),
        h('div',{class:'coach-intro'},portrait(puzzles?'riff':'mira'),h('div',{text:coaching})),
        h('div',{class:'match-head',role:'status'},h('b',{text:message}),d.cue?h('strong',{class:'study-cue',text:d.cue}):null),
        d.lastSan?sub(t('Последний ход')+' · '+d.lastSan):null,
        note?h('b',{text:note}):null,
        h('div',{class:'match-actions'},!d.complete?hint:null,
          d.complete&&follow?button(t('Далее'),()=>practice(follow),'arena-cta'):null,
          button(t('Сначала'),()=>run('reset')),button(t('К заданиям'),back)));
      host.replaceChildren(h('div',{class:'match-grid study-board'},h('div',{class:'board-wrap'},pos),panel));
    } catch(e) { if(alive()) { toast(e.message,{error:true}); if(e.status===409) back(); } }
    finally { busy=false; if(alive()) host.removeAttribute('aria-busy'); }
  }
}
