import { h, modal, reauthBox, toast, icon } from './ui.js';
import { myChecks } from './admin-checks.js';
import { reportPanel,priorityTag } from './admin-fair-play.js';
import { replay } from './chess-replay.js';
import { t } from './i18n.js';
import { S } from './state.js';
import { can, fmtDt } from './labels.js';
import * as api from './api.js';

const source = c => [
  c.signal === 'fair' && t('Совпало несколько признаков'),
  c.signal === 'illegal' && t('Повторные недопустимые ходы'),
  c.signal === 'focus' && t('Вкладка часто скрывалась'),
  c.signal === 'timing' && t('Ровные интервалы в нескольких партиях'),
  c.report && t('Жалоба') + ' · ' + ({ assistance:t('Подсказки со стороны'), stalling:t('Затягивание партии'), other:t('Другое') })[c.report],
].filter(Boolean).join(' · ');
const status = c => ({
  open:t('На проверке'), dismissed:t('Закрыто без мер'), revoked:t('Ограничение снято'),
  limited: Date.parse(c.restricted_until) > Date.now() ? t('Ограничено до {date}', {date:fmtDt(c.restricted_until)}) : t('Срок истёк'),
})[c.status] || (c.finished?t('Итоговый отчёт'):t('Наблюдение в игре'));
const action = (text, onclick, kind = 'sec') => h('button',{class:'btn small '+kind, onclick}, text);
const hint = text => h('div',{class:'hint',text});
const showError = e => toast(e.message,{error:true});

async function review(path, pane, refresh) {
  const { item, moves, invalid, activity, pace, fair, queue } = await api.get('/admin/games/' + path);
  const id=item.id;
  if (!pane.isConnected) return;
  const { preview, controls, go } = replay(moves,item.white_id===item.player_id?'w':'b');
  const jump=n=>{
    go(n);
    if(matchMedia('(max-width:680px)').matches) preview.scrollIntoView({block:'start'});
  };
  const tools=h('div',{class:'match-actions'});
  const decisions = h('div',{class:'match-actions'});
  const content = h('div',{class:'match-grid review-game'},
    h('div',{class:'stack fp-board'},preview,controls,tools),
    h('div',{class:'stack fp-body'}, h('b',{text:'@'+item.username}),hint(status(item)),h('div',{text:source(item)}),
      queue?hint(queue==='retry'?t('Проверка будет повторена автоматически.'):t('Анализ в очереди. Обновите отчёт через несколько секунд.')):null,
      fair?reportPanel(fair,moves,jump):null,
      hint(t('Отклонено ходов · {n}',{n:invalid})),
      id?h('div',{class:'notice',text:t('Сигнал требует проверки. Учитывайте задержки сети и ошибки управления.')}):null,
      pace?hint(t('Медиана времени за ход в {pace} после дебюта · {now} с в этой партии и {past} с за {n} прошлых партий.',
        {pace:pace.pace,now:(pace.current/1000).toFixed(1),past:(pace.normal/1000).toFixed(1),n:pace.games})):null,
      activity.events.length ? h('details',{class:'focus-report',open:true},
        h('summary',{text:t('Вкладка скрыта на {n} из {total} ходов',{n:activity.hidden,total:activity.turns})+
          (activity.share===null?'':' · '+activity.share+'%')}),
        hint(t('Смена окна сама по себе не доказывает нарушение.')),
        hint(t('Другое приложение определить нельзя.')),
        h('div',null,activity.events.map(e=>h('div',{text:(Math.floor(e.ply/2)+1)+(e.ply%2?'… ':'. ')+
          (e.fullscreen?'Выход из полного экрана · ':'')+(e.kind==='fullscreen'?'Адам Протект':e.kind==='hidden'?t('Вкладка скрыта'):t('Окно потеряло фокус'))+' · '+
          (e.ms===null?t('Возврат не зафиксирован'):(e.ms/1000).toFixed(1)+' '+t('с'))})))) : null,
      hint(t('Белые')+' · @'+item.white_name),hint(t('Чёрные')+' · @'+item.black_name),
      item.note ? h('div',{text:'@'+item.reviewer+' · '+item.note}) : null, decisions));
  const win=modal({title:t('Разбор партии')+' #'+(id||fair?.id),body:content,wide:true});
  win.el.classList.add('fp-window');
  tools.append(action(t('Обновить отчёт'),()=>{
    win.close();
    review(path,pane,refresh).catch(showError);
  }));
  if(fair?.finished && !fair.deep && !queue && can(S.me,'games.moderate')) {
    const retry=action(t('Проверить глубже'),async()=>{
      retry.disabled=true;
      try {
        await api.post('/admin/games/reports/'+fair.id+'/recheck');
        toast(t('Анализ в очереди. Обновите отчёт через несколько секунд.'));
      } catch(e) { showError(e); retry.disabled=false; }
    });
    tools.append(retry);
  }
  if(!id) return;
  const decide = (decision, name, danger) => action(name, async()=>{
    const auth = await reauthBox(name, t('Решение касается только сетевых шахмат. Оно появится в журнале действий.'), {reason:true,danger});
    if (!auth || !win.el.isConnected) return;
    try {
      await api.post(`/admin/games/${id}/decision`, {decision,...auth});
      win.close(); toast(t('Сохранено')); await refresh();
    } catch(e) { showError(e); }
  },danger ? 'danger' : 'sec');
  if (!can(S.me,'games.moderate') || [item.white_id,item.black_id].includes(S.me.id)) return;
  if (item.status === 'open') decisions.append(decide('dismissed',t('Закрыть без мер'),false),decide('limited',t('Ограничить на 24 часа'),true));
  if (item.status === 'limited' && Date.parse(item.restricted_until)>Date.now()) decisions.append(decide('revoked',t('Снять ограничение'),false));
}

export async function viewGameCases(pane) {
  const personal=myChecks();
  const stats = h('div',{class:'stats'}), list = h('div',{class:'case-list'}), more = h('div');
  const query=h('input',{type:'search',placeholder:t('Точный ник игрока'),'aria-label':t('Точный ник игрока'),maxlength:40});
  const scope=h('select',{'aria-label':t('Статус')},[
    ['0',t('На проверке')],['watch',t('Наблюдение в игре')],['reports',t('Все отчёты')],['1',t('Архив')],
  ].map(([value,text])=>h('option',{value,text})));
  let sequence=0;
  async function load(before) {
    const serial=++sequence;
    const params=new URLSearchParams({scope:scope.value,closed:scope.value==='1'?'1':'0',q:query.value.trim()});
    if(before) params.set('before',before);
    const {items,next,counts}=await api.get('/admin/games?'+params);
    if(serial!==sequence || !pane.isConnected) return;
    stats.replaceChildren(...[[t('Идут сейчас'),counts.active],[t('На проверке'),counts.pending],[t('Ограничения'),counts.limited],
      [t('Наблюдение в игре'),counts.watching],[t('Анализ в очереди'),counts.queued]]
      .map(([name,n])=>h('div',{class:'stat'},h('b',{text:n}),h('span',{text:name}))));
    if(!before) list.replaceChildren();
    for(const item of items) {
      const path=item.id||'reports/'+item.report_id;
      list.append(h('button',{class:'case-row',onclick:()=>review(path,pane,()=>load()).catch(showError)},
        icon(item.signal?'shield':'flag'),h('div',null,h('b',{text:'@'+item.username}),
          h('div',{text:source(item)}),hint(fmtDt(item.checked_at||item.created_at)+' · '+status(item))),
        item.report_id?priorityTag(item.priority):null,icon('fwd')));
    }
    if(!list.childElementCount) list.append(h('div',{class:'empty',text:scope.value==='0' && !query.value.trim()
      ?t('Нет обращений, по которым вы можете принять решение.'):t('Записей по этому фильтру нет.')}));
    more.replaceChildren();
    if(next) more.append(action(t('Загрузить ещё'),()=>load(next).catch(showError)));
  }
  scope.onchange=()=>load().catch(showError);
  query.onkeydown=e=>{ if(e.key==='Enter') scope.onchange(); };
  query.onsearch=scope.onchange;
  pane.append(stats,personal.root,h('div',{class:'fp-filters'},scope,query,action(t('Обновить'),()=>{
    personal.refresh();
    scope.onchange();
  })),list,more);
  await Promise.all([load(),personal.refresh()]);
}
