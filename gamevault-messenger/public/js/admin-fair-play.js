import { h, icon } from './ui.js';
import { t } from './i18n.js';
import { fmtDt } from './labels.js';

const labels=()=>({
  fullscreen:'Несколько выходов из полного экрана при скачке точности',
  match:t('Высокая доля первых вариантов'),
  segment:t('Сильный отрезок из восьми решений'),
  run:t('Серия совпадений подряд'),
  hard:t('Точные решения в сложных позициях'),
  personal:t('Выше своего обычного уровня'),
  surge:t('Резкий скачок силы игры'),
  trend:t('Улучшение держится несколько партий'),
  group:t('Выше уровня группы по Elo'),
  shift:t('Скачок по ходу партии'),
  tempo:t('Однообразное время размышления'),
  return:t('Совпадения после возврата во вкладку'),
});
const pct=n=>n==null?'—':n+'%';
const time=ms=>ms==null?'—':(ms/1000).toFixed(2)+' '+t('с');
const note=text=>h('div',{class:'hint',text});
const metric=(label,value,explain)=>h('div',{class:'fp-stat'},h('span',{text:label}),
  h('b',{text:value}),explain?note(explain):null);
const pair=(text,value)=>h('div',{class:'fp-pair'},h('span',{text}),h('b',{text:value}));
const sub=(title,...content)=>h('details',{class:'fp-fold'},h('summary',{text:title}),...content);
const level=score=>score==null?'empty':score>=60?'high':score>=35?'mid':'low';
export const priorityTag=score=>h('span',{class:'fp-tag '+level(score),title:t('Приоритет проверки'),text:score==null?'—':score+'/100'});
function comparison(title,reference) {
  if(!reference) return h('div',{class:'fp-compare'},h('b',{text:title}),note(t('Мало данных для сравнения.')));
  return h('div',{class:'fp-compare'},h('b',{text:title}),
    note(t('Партий · {g}  /  решений · {n}',{g:reference.games,n:reference.n})+
      (reference.players?' · '+t('Игроков · {n}',{n:reference.players}):'')),
    pair(t('Совпадения раньше'),pct(reference.match)),pair(t('Ожидание для этих позиций'),pct(reference.expected)),
    pair(t('Разница'),(reference.delta>0?'+':'')+reference.delta+' '+t('п. п.')),
    reference.loss!=null?pair(t('Обычная потеря в пешках'),(reference.loss/100).toFixed(2)):null,
    reference.tempo!=null?pair(t('Типичное время хода'),time(reference.tempo)):null);
}

export function reportPanel(f,moves,jump) {
  const title=f.alert?t('Совпало несколько признаков'):f.priority==null?t('Недостаточно ходов')
    :f.watched?t('Стоит присмотреться'):t('Мало совпадающих признаков');
  const map=labels();
  const checkpoints=[['watch',t('Начало наблюдения')],['alert',t('Причина автожалобы')],['final',t('До углублённой проверки')]]
    .filter(([key])=>f.log?.[key]).map(([key,label])=>{
      const point=f.log[key];
      return h('div',{class:'fp-compare'},pair(label,point.priority==null?'—':point.priority+'/100'),
        note(t('После хода {m} совпало {hits} из {n} решений.',{m:point.total,hits:point.hits,n:point.n})),
        point.signals.length?note(point.signals.map(id=>map[id]).filter(Boolean).join(' · ')):null);
    });
  const moments=f.moments.map(m=>{
    const san=moves[m.ply]?.san;
    if(!san) return null;
    const why=[m.shift&&map.shift,m.returned&&map.return,m.critical&&map.hard,m.run&&map.run].filter(Boolean).join(' · ');
    return h('button',{class:'fp-moment',title:why,onclick:()=>jump(m.ply+1)},
      h('b',{text:(Math.floor(m.ply/2)+1)+(m.ply%2?'… ':'. ')+san}),h('span',{text:why}),icon('fwd'));
  });
  return h('div',{class:'fair-panel'},
    h('b',{text:'Адам Протект'}),
    f.fullscreenExits?note(t('Повторные выходы из полного экрана')+' · '+f.fullscreenExits):null,
    h('div',{class:'fp-lead '+level(f.priority)},
      h('div',{class:'fp-pair'},h('b',{text:t('Приоритет проверки')}),priorityTag(f.priority)),
      f.priority!=null?h('progress',{value:f.priority,max:100}):null,
      h('strong',{text:title}),
      note(t('Баллы помогают выбрать партии для проверки. Они не показывают вероятность читерства.'))),
    note([f.deep?t('Углублённая проверка'):f.finished?t('Итоговый отчёт'):t('Наблюдение в игре'),
      fmtDt(f.checked),f.pace,f.elo!=null?f.elo+' Elo':null].filter(Boolean).join(' · ')),
    h('div',{class:'fp-grid'},
      metric(t('Совпадения со Stockfish'),pct(f.matches),f.hits+' / '+f.n),
      metric(t('Сложные решения'),pct(f.hardRate),f.criticalHits+' / '+f.critical),
      metric(t('Близкие к лучшему'),pct(f.near),t('Потеря до 0,35 пешки')),
      metric(t('Серия совпадений'),f.run.length,t('Подряд'))),
    note(t('Учтено {n} из {total} ходов игрока.',{n:f.n,total:f.total})),
    f.finished && f.hits?note(t('Два прохода движка совпали с игроком на {n} ходах из {m} лучших.',{n:f.verified,m:f.hits})):null,
    f.log?.alert && !f.alert?note(t('При новом анализе оснований для автожалобы стало меньше. Сравните результаты перед решением.')):null,
    checkpoints.length?sub(t('Как менялся отчёт'),checkpoints):null,
    !f.reliable?note(t('Повторная проверка ослабила сигнал. Приоритет снижен.')):null,
    f.shift?h('div',{class:'fp-shift'},h('b',{text:map.shift}),h('strong',{text:pct(f.shift.earlier)+' → '+pct(f.shift.later)})):null,
    f.shift?.last!=null?note(t('С хода {start} по {end} совпали {hits} из 8 решений. До этого совпадений было {before}.',
      {start:Math.floor(f.shift.ply/2)+1,end:Math.floor(f.shift.last/2)+1,hits:f.shift.hits,before:pct(f.shift.earlier)})):null,
    f.signals.length?h('div',{class:'fp-reasons'},f.signals.map(s=>pair(map[s.id],'+'+s.points))):null,
    moments.length?h('div',{class:'fp-moments'},h('b',{text:t('Посмотреть на доске')}),moments):null,
    f.surge?h('div',{class:'fp-compare'},h('b',{text:t('Скачок силы игры')}),
      note(t('Партий в истории · {g}',{g:f.surge.games})),
      pair(t('Обычная потеря, сотых пешки'),f.surge.baseline),pair(t('В этой партии'),f.surge.current),
      pair(t('Во сколько раз точнее'),'×'+f.surge.ratio),pair(t('Отклонение от своей нормы'),f.surge.z+'σ'),
      note(t('Это повод для проверки человеком, а не доказательство: игроки тоже быстро растут.'))):null,
    comparison(t('История игрока'),f.own),comparison(t('Соперники близкого уровня'),f.group),
    f.recent.length?sub(t('Прошлые партии'),f.recent.map(r=>pair(fmtDt(r.at)+' · '+r.pace,pct(r.match)+' / '+r.n))):null,
    sub(t('Как считали'),
      pair(t('Средняя потеря в пешках'),f.loss==null?'—':(f.loss/100).toFixed(2)),
      pair(t('Ошибки от 1,2 пешки'),f.errors),
      f.tempo!=null?[pair(t('Типичное время хода'),time(f.tempo)),pair(t('Разброс времени'),time(f.jitter)),
        pair(t('Лучшие ходы после возврата'),f.afterReturn)]:null,
      note(t('Сравниваем варианты Stockfish 11 только для сыгранных ходов. Пропускаем начало партии, шахи своему королю, простые ответные взятия, цейтнот и позиции с большим перевесом.')),
      note(t('В длинной партии проверяем выборку до 96 ходов обеих сторон. Сложным считаем тихий выбор из многих ходов с заметной разницей между двумя лучшими вариантами.')),
      note(t('Ожидание учитывает сложность позиций и прошлые партии того же режима. В группе нужно минимум 10 других игроков. Шкала ограничена 100 баллами.'))));
}
