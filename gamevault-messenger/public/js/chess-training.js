import { h, modal, toast } from './ui.js';
import { S } from './state.js';
import { t } from './i18n.js';
import { board, piece } from './board.js';
import { portrait } from './arena-portraits.js';
import * as api from './api.js';

const roster = () => ({
  pip:[t('Пик'),t('Начинающий'),t('Давай разомнёмся. Иногда я забываю про свои пешки!')],
  fox:[t('Искра'),t('Атака'),t('Люблю давать шах. Не оставляй короля без защиты!')],
  atlas:[t('Атлас'),t('Защита'),t('Мои фигуры прикрывают друг друга. Попробуй найти слабое место.')],
  lynx:[t('Нокс'),t('Расчёт'),t('Перед ходом я смотрю, чем ты ответишь. А ты?')],
  takt:[t('Такт'),t('Первые шаги'),t('Мур! Сначала дам намёк. Ещё раз нажмёшь — покажу ход.')],
  mira:[t('Мира'),t('Стратегия'),t('Учимся занимать центр и выводить фигуры на хорошие поля.')],
  riff:[t('Рифф'),t('Тактика'),t('Ищем шахи и выгодные взятия. Посмотрим, что пропустил соперник.')],
});
export const botName = id => roster()[id]?.[0] || t('Тренировочный бот');
const small = (label,onclick) => h('button',{class:'btn small sec',onclick},label);
const sub = text => h('span',{class:'hint',text});

export function trainingSetup(start, withCoach) {
  const team = roster();
  const key = 'gv.chess.preferences.' + S.me.id;
  let prefs;
  try { prefs = JSON.parse(localStorage.getItem(key)); } catch {}
  const bots = ['pip','fox','atlas','lynx'], guides = ['takt','mira','riff'];
  let bot = bots.includes(prefs?.bot) ? prefs.bot : 'pip';
  let coach = guides.includes(prefs?.coach) ? prefs.coach : 'takt';
  let color = ['w','b','random'].includes(prefs?.color) ? prefs.color : 'w';
  const body = h('div',{class:'training-setup stack'});
  const intro = h('div',{class:'coach-intro','aria-live':'polite'});
  function say(id) {
    const [name,style,quote] = team[id];
    intro.replaceChildren(portrait(id),h('div',null,h('b',{text:name+' · '+style}),h('div',{text:quote})));
  }
  function pick(ids,current,select) {
    const grid = h('div',{class:'roster'});
    for(const id of ids) {
      const [name,style] = team[id];
      grid.append(h('button',{class:'roster-card',dataset:{id},'aria-pressed':String(current===id),onclick:e=>{
        for(const button of grid.children) button.setAttribute('aria-pressed',String(button===e.currentTarget));
        select(id); say(id);
      }},portrait(id),h('strong',{text:name}),sub(style)));
    }
    return grid;
  }
  const colors = h('div',{class:'pick-color',role:'group','aria-label':t('Цвет фигур')});
  for(const [value,label,shape] of [['w',t('Белые'),'K'],['random',t('Случайно')],['b',t('Чёрные'),'k']]){
    colors.append(h('button',{'aria-pressed':String(color===value),onclick:e=>{
      color=value;
      for(const b of colors.children) b.setAttribute('aria-pressed',String(b===e.currentTarget));
    }},shape ? piece(shape) : h('b',{text:'?'}),label));
  }
  say(withCoach ? coach : bot);
  body.append(intro,h('b',{text:t('Соперник')}),pick(bots,bot,id=>{bot=id;}));
  if(withCoach) body.append(h('b',{text:t('Тренер')}),pick(guides,coach,id=>{coach=id;}));
  body.append(colors);
  if(!prefs) {
    const level = h('div',{class:'level-picks'});
    for(const [label,opponent,mentor] of [[t('Не играл'),'pip','takt'],[t('Играл'),'fox','mira'],[t('Профессионал'),'lynx','riff']]){
      level.append(small(label,()=>{
        body.querySelector(`[data-id="${opponent}"]`).click();
        body.querySelector(`[data-id="${mentor}"]`)?.click();
        level.remove();
      }));
    }
    body.prepend(level);
  }
  modal({title:withCoach?t('Игра с тренером'):t('Выбери бота'),body,
    actions:[{label:t('Назад'),kind:'sec'},{label:t('Играть'),onClick:async()=>{
      try { localStorage.setItem(key,JSON.stringify({bot,coach,color})); } catch {}
      return start('bot',{bot,coach:withCoach?coach:null,color});
    }}]});
}

const advice = key => ({
  mate:t('Есть мат в один ход. Как закрыть королю все выходы?'),
  escape:t('Король под шахом. Попробуй убрать угрозу.'),
  castle:t('Можно сделать рокировку и укрыть короля.'),
  capture:t('Посмотри, какую фигуру можно взять. Проверь ответ соперника.'),
  promote:t('Пешка уже рядом с превращением.'),
  check:t('Поищи шах и подумай, куда отступит король.'),
  center:t('Попробуй занять центр пешкой или фигурой.'),
  develop:t('Выведи коня или слона со стартового поля.'),
  space:t('Сравни доступные поля и проверь, кто их защищает.'),
})[key];

export function coaching(game,act) {
  const style = game.coach, name = botName(style);
  const done = game.state === 'finished';
  const echo = game.echo, alt = game.alternative;
  const line = h('div',{'aria-live':'polite',text:echo && !alt ? t('Попробуй другой ход. Сравним, что ответит бот.')
    : alt ? t('Теперь можно сравнить оба продолжения.')
    : game.check ? advice('escape')
    : game.moves.length < 2 ? roster()[style][2]
    : style==='riff' ? t('Есть ли у тебя шах или взятие?')
    : style==='mira' ? t('Какая твоя фигура пока не участвует в игре?')
    : t('Что изменил последний ход соперника?')});
  const tools = h('div',{class:'match-actions'});
  const card = h('div',{class:'coach-panel'},h('div',{class:'coach-intro'},portrait(style),h('div',null,h('b',{text:name}),line)),tools);
  let suggestion, revealed = false;
  const help = small(t('Намёк'),async()=>{
    help.disabled = true;
    try {
      if (!suggestion) suggestion=await api.post(`/games/${game.id}/hint`,{version:game.version});
      if (!card.isConnected || suggestion.version !== game.version) return;
      if(!revealed){
        line.textContent=advice(suggestion.idea);
        help.textContent=t('Показать ход');
        revealed=true;
      } else {
        const grid = card.closest('.match-grid').querySelector('.chess-board');
        const from = suggestion.lan.slice(0,2), to = suggestion.lan.slice(2,4);
        for(const sq of [from,to]) grid.querySelector(`[data-sq="${sq}"]`).classList.add('coach-square');
        line.textContent = from+' → '+to+' · '+suggestion.san+' — '+advice(suggestion.idea);
        help.hidden = true;
      }
    } catch(e) { toast(e.message,{error:true}); } finally { help.disabled = false; }
  });
  if(!done) tools.append(help);
  if(!done && game.moves.length>=2) tools.append(small(t('Эхо хода'),()=>act('echo')));
  if(alt) tools.append(small(t('Сравнить'),()=>{
    const panel=(v,label)=>h('div',{class:'stack'},h('b',{text:label}),
      board({fen:v.fen,last:v.last,check:v.check,color:game.color}),h('b',{text:v.line}),
      sub(t('Материал за два полухода')+' '+(v.change>0?'+':'')+v.change));
    modal({title:t('Эхо хода'),wide:true,body:h('div',{class:'stack'},
      h('div',{class:'echo-compare'},panel(echo,t('Было')),panel(alt,t('Стало'))),
      sub(t('Сравни положение короля и фигур. Баланс взятий сам по себе не определяет лучший ход.')))});
  }));
  return card;
}
