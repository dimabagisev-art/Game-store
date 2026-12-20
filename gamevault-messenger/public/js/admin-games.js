import { h, modal, reauthBox, toast, icon } from './ui.js';
import { replay } from './chess-replay.js';
import { t } from './i18n.js';
import { S } from './state.js';
import { can, fmtDt } from './labels.js';
import * as api from './api.js';

const source = c => [
  c.signal === 'illegal' && t('Повторные недопустимые ходы'),
  c.signal === 'focus' && t('Вкладка часто скрывалась'),
  c.signal === 'timing' && t('Ровные интервалы в нескольких партиях'),
  c.report && t('Жалоба') + ' · ' + ({ assistance:t('Подсказки со стороны'), stalling:t('Затягивание партии'), other:t('Другое') })[c.report],
].filter(Boolean).join(' · ');
const status = c => ({
  open:t('На проверке'), dismissed:t('Закрыто без мер'), revoked:t('Ограничение снято'),
  limited: Date.parse(c.restricted_until) > Date.now() ? t('Ограничено до {date}', {date:fmtDt(c.restricted_until)}) : t('Срок истёк'),
})[c.status];
const action = (text, onclick, kind = 'sec') => h('button',{class:'btn small '+kind, onclick}, text);
const hint = text => h('div',{class:'hint',text});
const showError = e => toast(e.message,{error:true});

async function review(id, pane, refresh) {
  const { item, moves, invalid, activity, pace } = await api.get('/admin/games/' + id);
  if (!pane.isConnected) return;
  const { preview, controls } = replay(moves);
  const decisions = h('div',{class:'match-actions'});
  const content = h('div',{class:'match-grid review-game'},
    h('div',{class:'stack'},preview,controls),
    h('div',{class:'stack'}, h('b',{text:'@'+item.username}),hint(status(item)),h('div',{text:source(item)}),
      hint(t('Отклонено ходов · {n}',{n:invalid})),
      h('div',{class:'notice',text:t('Сигнал требует проверки. Учитывайте задержки сети и ошибки управления.')}),
      pace?hint(t('Медиана времени за ход в {pace} после дебюта · {now} с в этой партии и {past} с за {n} прошлых партий.',
        {pace:pace.pace,now:(pace.current/1000).toFixed(1),past:(pace.normal/1000).toFixed(1),n:pace.games})):null,
      activity.events.length ? h('details',{class:'focus-report',open:true},
        h('summary',{text:t('Вкладка скрыта на {n} из {total} ходов',{n:activity.hidden,total:activity.turns})+
          (activity.share===null?'':' · '+activity.share+'%')}),
        hint(t('Смена окна сама по себе не доказывает нарушение.')),
        hint(t('Другое приложение определить нельзя.')),
        h('div',null,activity.events.map(e=>h('div',{text:(Math.floor(e.ply/2)+1)+(e.ply%2?'… ':'. ')+
          (e.kind==='hidden'?t('Вкладка скрыта'):t('Окно потеряло фокус'))+' · '+
          (e.ms===null?t('Возврат не зафиксирован'):(e.ms/1000).toFixed(1)+' '+t('с'))})))) : null,
      hint(t('Белые')+' · @'+item.white_name),hint(t('Чёрные')+' · @'+item.black_name),
      item.note ? h('div',{text:'@'+item.reviewer+' · '+item.note}) : null, decisions));
  const win = modal({title:t('Разбор партии')+' #'+id,body:content,wide:true});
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
  const stats = h('div',{class:'stats'}), list = h('div',{class:'case-list'}), more = h('div');
  const scope = h('select',{'aria-label':t('Статус')},h('option',{value:'0',text:t('На проверке')}),h('option',{value:'1',text:t('Архив')}));
  let sequence = 0;
  async function load(before) {
    const serial = ++sequence;
    const {items, next, counts} = await api.get(`/admin/games?closed=${scope.value}${before ? '&before=' + before : ''}`);
    if (serial !== sequence || !pane.isConnected) return;
    stats.replaceChildren(...[[t('Идут сейчас'),counts.active],[t('На проверке'),counts.pending],[t('Ограничения'),counts.limited]]
      .map(([name,n])=>h('div',{class:'stat'},h('b',{text:n}),h('span',{text:name}))));
    if (!before) list.replaceChildren();
    for (const item of items) list.append(h('button',{class:'case-row',onclick:()=>review(item.id,pane,()=>load()).catch(showError)},
      icon(item.signal?'shield':'flag'),h('div',null,h('b',{text:'@'+item.username}),h('div',{text:source(item)}),hint(fmtDt(item.created_at)+' · '+status(item))),icon('fwd')));
    if (!list.childElementCount) list.append(h('div',{class:'empty',text:t('Обращений пока нет.')}));
    more.replaceChildren();
    if (next) more.append(action(t('Загрузить ещё'),()=>load(next).catch(showError)));
  }
  scope.onchange = () => load().catch(showError);
  pane.append(stats,h('div',{class:'row sp'},scope,action(t('Обновить'),scope.onchange)),list,more);
  await load();
}
