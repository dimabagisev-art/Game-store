import { regionOption } from './adam.js';
import { h, icon, toast } from './ui.js';
import { t } from './i18n.js';
import { S, prefs } from './state.js';
import { piece } from './board.js';
import { portrait } from './arena-portraits.js';
import { checkBadge } from './arena-checks.js';
import { trainingSetup } from './chess-training.js';
import { schoolPage } from './arena-school.js';
import * as api from './api.js';

const pools=()=>({bullet:t('Пуля'),blitz:t('Блиц'),rapid:t('Быстрые'),daily:t('Ежедневно'),puzzle:t('Задачи')});
const glyphs={
  bullet:'M6 19L4 20l1-3L14 5l6-2-1 6-10 9zM12 8l4 4M3 13l4-5M12 21l5-4',
  blitz:'M14 2L4 14h6l-1 8 11-13h-7z',
  rapid:'M12 6a8 8 0 1 0 .01 0M12 10v5l3 1M10 2h4M12 2v4M18 8l2-2',
  daily:'M12 7a5 5 0 1 0 .01 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1',
  puzzle:'M4 4h6a2.5 2.5 0 1 1 5 0h5v6a2.5 2.5 0 1 0 0 5v5h-6a2.5 2.5 0 1 0-5 0H4v-6a2.5 2.5 0 1 1 0-5z',
  study:'M2 8l10-5 10 5-10 5zm4 3v6l6 3 6-3v-6M22 9v7',
  history:'M4 6v5h5M4 11a8 8 0 1 1 1 6M12 8v5l4 1',
  play:'M7 4l13 8-13 8z',
};
function badge(key) {
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('class','arena-glyph '+key);
  svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',glyphs[key]);
  svg.append(path);
  return svg;
}
const sub=text=>h('div',{class:'hint',text});
const title=text=>h('h3',{text});
const button=(text,onclick,kind='sec')=>h('button',{class:'btn '+kind,onclick},text);
export const delta=n=>n>0?'+'+n:String(n);
export const paceLabel=pace=>pace.endsWith('d') ? t('{n} дн. на ход',{n:parseInt(pace)}) :
  pace.endsWith('+0') ? t('{n} мин',{n:parseInt(pace)}) : pace;

export function arenaHome(host,data,{current,showMatch,resume,home,opponent,score,section,invite}) {
  const labels=pools();
  const key='chess.'+S.me.id;
  let pace=prefs.get(key+'.pace','10+0');
  if(!Object.values(data.pools).flat().includes(pace)) pace='10+0';
  const group=()=>Object.keys(data.pools).find(k=>data.pools[k].includes(pace));
  const nav=h('nav',{class:'arena-nav','aria-label':'Checkmate Arena'});
  const panel=h('div',{class:'arena-section'});
  const controls=h('div',{class:'arena-home'},nav,panel);
  const input=h('input',{class:'room-code',placeholder:t('Код комнаты'),'aria-label':t('Код комнаты'),
    value:invite||'',maxlength:10,autocomplete:'off',onkeydown:e=>{ if(e.key==='Enter') start('join'); }});
  let pending=false, revision=0;
  async function start(mode,selection={}) {
    if(pending || !current()) return false;
    pending=true;
    controls.setAttribute('aria-busy','true');
    try {
      const game=await api.post('/games/start',{mode,code:input.value.trim(),pace,...selection});
      if(current()) showMatch(game);
    } catch(e) {
      if(!current()) return;
      toast(e.message,{error:true});
      if(e.status===409) home();
      else return false;
    } finally { pending=false; controls.removeAttribute('aria-busy'); }
  }
  function ratings(full=false) {
    return h('div',{class:'arena-ratings'+(full?' detailed':'')},Object.entries(data.ratings).map(([k,r])=>
      h('button',{onclick:()=>k==='puzzle'?select('puzzle'):full?choosePool(k):select('history')},
        badge(k),h('span',{text:labels[k]}),h('b',{text:r.elo+(r.provisional?'?':''),title:r.provisional?t('Оценочный рейтинг: он ещё уточняется и меняется сильнее.'):t('Точность рейтинга ±{n}',{n:Math.round(r.rd*2)})}),
        full ? sub(t('Победы {w} · Ничьи {d} · Поражения {l}',{w:r.wins,d:r.draws,l:r.losses})) : null)));
  }
  function choosePool(k) {
    pace=data.pools[k][0];
    prefs.set(key+'.pace',pace);
    select('play');
  }
  function list(items,daily=false) {
    return h('div',{class:'arena-list'},items.map(g=>
      h('button',{onclick:()=>resume(g.id)},g.bot?portrait(g.bot):badge(g.pool),
        h('div',null,h('strong',{text:opponent(g)}),
          sub(paceLabel(g.pace)+' · '+new Date(daily?g.deadline:g.at).toLocaleString([], {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})),
          !daily?checkBadge(g,true):null),
        h('b',{text:daily?(g.mine?t('Твой ход'):t('Ход соперника')):score(g)+(g.rating?'  '+delta(g.rating.change):'')}),icon('fwd'))));
  }
  function play() {
    const online=h('div',{class:'arena-online'});
    const timer=h('details',{class:'pace-details'}), selected=h('summary');
    const choices=h('div',{class:'pace-choices'});
    const rated=h('input',{type:'checkbox',checked:prefs.get(key+'.rated','1')==='1',
      onchange:()=>{ prefs.set(key+'.rated',rated.checked?'1':'0'); update(); }});
    const info=sub('');
    const disclosure=h('div',{class:'adam-info'},h('b',{text:'Адам Протект'}),
      sub(t('В рейтинговой игре отмечаются смена вкладки и выход из полного экрана. Один выход не доказывает нарушение.')));
    function update() {
      selected.replaceChildren(badge(group()),h('b',{text:labels[group()]}),h('span',{text:paceLabel(pace)}));
      for(const b of choices.querySelectorAll('button')) b.setAttribute('aria-pressed',String(b.dataset.pace===pace));
      const live=rated.checked && group()!=='daily';
      disclosure.hidden=!live || data.adam==='off';
      info.hidden=live || (rated.checked && data.adam==='off');
      info.textContent=rated.checked && group()!=='daily'?t('Для честной игры сравниваем ходы с движком и историей. На твоём ходу отмечаем скрытие вкладки и потерю фокуса.')
        : group()==='daily'?t('Срок обновляется на каждом ходу. До пяти партий. В рейтинге сравниваем ходы с движком и историей.'):t('Результат не повлияет на Elo.');
    }
    for(const [id,values] of Object.entries(data.pools)) {
      choices.append(h('div',{class:'pace-row'},h('b',null,badge(id),labels[id]),
        values.map(value=>h('button',{dataset:{pace:value},onclick:()=>{
          pace=value; prefs.set(key+'.pace',pace); update(); timer.open=false;
        }},value.endsWith('d')?t('{n} дн.',{n:parseInt(value)}):paceLabel(value)))));
    }
    timer.append(selected,choices,sub(t('Первое число — минуты на партию, второе — секунды за ход.')));
    update();
    const hero=h('div',{class:'arena-hero'},h('div',null,h('small',{text:t('Твоя арена')}),
      h('h2',{text:data.current?t('Продолжить партию'):t('Новая партия')})),
      h('div',{class:'hero-men','aria-hidden':'true'},piece('k'),piece('N')));
    online.append(hero);

    const side=h('div',{class:'arena-side'});
    if(data.current) {
      online.append(button(t('Продолжить партию'),()=>resume(data.current.id),'arena-cta'));
    } else {
      if(data.until) online.append(h('div',{class:'notice',text:t('Сетевые партии недоступны до {date}',{date:new Date(data.until).toLocaleString()})}));
      else online.append(timer,h('label',{class:'pace-rated'},rated,t('Рейтинговая партия')),
        button(t('Найти соперника'),()=>start('quick',{rated:rated.checked}),'arena-cta'),info,disclosure);
      const training=(id,text,coach)=>h('button',{class:'arena-partner',onclick:()=>trainingSetup(start,coach)},
        portrait(id),h('b',{text}),icon('fwd'));
      side.append(title(t('Тренировка')),training('pip',t('Сыграть с ботом'),false),training('takt',t('Сыграть с тренером'),true));
      if(invite && !data.until) online.prepend(h('div',{class:'adam-info'},h('b',{text:t('Приглашение в партию')+' · '+invite}),
        button(t('Войти в комнату'),()=>start('join'),'arena-cta')));
      if(!data.until) side.append(title(t('С другом')),button(t('Создать комнату'),()=>start('room')),
        h('div',{class:'row'},input,button(t('Войти'),()=>start('join'))),sub(t('В комнате играют без рейтинга.')));
    }
    const region=regionOption(data);
    if(region) side.append(region);
    if(data.daily.length) side.prepend(title(t('Ежедневно')),list(data.daily,true));
    if(!side.childElementCount) side.append(title(t('Последние партии')),data.recent.length?list(data.recent.slice(0,3)):sub(t('Здесь появятся завершённые партии.')));
    const intro=h('div',{class:'arena-intro'});
    if(!prefs.get(key+'.level','')) {
      const options=[[t('Не играл'),'pip','takt'],[t('Играл'),'fox','mira'],[t('Профессионал'),'lynx','riff']];
      intro.append(h('b',{text:t('Какой у тебя опыт?')}),h('div',null,options.map(([label,bot,coach])=>button(label,()=>{
        prefs.set(key+'.level',bot);
        try {
          const k='gv.chess.preferences.'+S.me.id;
          if(!localStorage.getItem(k)) localStorage.setItem(k,JSON.stringify({bot,coach,color:'w'}));
        } catch {}
        intro.remove();
        if(bot==='pip') select('study');
      }))));
    }
    panel.append(intro,h('div',{class:'arena-columns'},online,side),ratings());
  }
  function history() {
    panel.append(title(t('Мой рейтинг')),ratings(true),
      sub(t('Рейтинг считается по системе Glicko, как на chess.com: новичок стартует с 1200 и пока «оценочный» (знак «?»), поэтому первые партии двигают его сильнее. Новый контроль времени начинается с ближайшего по скорости рейтинга. В сетевых партиях рейтинг меняется после хода обеих сторон.')),
      title(t('Последние партии')),data.recent.length?list(data.recent):sub(t('Здесь появятся завершённые партии.')));
  }
  function select(page) {
    const serial=++revision;
    for(const b of nav.children) b.setAttribute('aria-pressed',String(b.dataset.page===page));
    panel.replaceChildren();
    host.closest('.modal-b').scrollTop=0;
    if(page==='play') play();
    else if(page==='history') history();
    else schoolPage(panel,page,()=>current()&&revision===serial,()=>home(page),data.ratings.puzzle.elo);
  }
  for(const [id,label] of [['play',t('Играть')],['study',t('Учиться')],['puzzle',t('Задачи')],['history',t('История')]]) {
    nav.append(h('button',{dataset:{page:id},onclick:()=>select(id)},badge(id),label));
  }
  host.append(controls);
  select(section);
}
