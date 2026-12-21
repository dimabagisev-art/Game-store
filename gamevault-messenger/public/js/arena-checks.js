import { t } from './i18n.js';
import { h, icon } from './ui.js';
import * as api from './api.js';

export const waitingForCheck=status=>status==='pending' || status==='retry';
export function checkText(status) {
  switch(status) {
    case 'pending': return t('Античит проверяет партию…');
    case 'retry': return t('Античит повторит проверку');
    case 'done': return t('Античит завершил проверку');
    case 'short': return t('Проверено · мало данных для оценки');
    default: return t('Статус проверки недоступен');
  }
}

// Only a processing receipt, separate from the optional player-facing analysis.
// Delay and back off while queued. Detached pages never start another poll.
export function checkBadge(game,compact=false) {
  if(game.state!=='finished' || game.result==='*') return null;
  if(!game.rated || !game.black) {
    if(compact) return null;
    return h('div',{class:'hint',text:game.bot?t('В тренировке с ботом античит выключен.')
      :t('В игре без рейтинга античит проверяет партию по обращению.')});
  }
  const box=h('div',{class:'check-receipt'+(compact?' compact':''),'aria-live':'polite'});
  let attempts=0;
  function render(status) {
    box.dataset.check=status;
    const pending=waitingForCheck(status);
    const explain=status==='short'?t('Для оценки вашей игры не хватило подходящих ходов.')
      :status==='pending'?t('Результат появится автоматически. Запускать разбор партии не нужно.'):null;
    const label=status==='short' && !compact?t('Античит завершил проверку'):checkText(status);
    box.replaceChildren(icon(pending?'clock':'shield'),h('div',null,h('strong',{text:label}),
      !compact && explain?h('div',{class:'hint',text:explain}):null));
    if(!pending) return;
    if(attempts<7) setTimeout(poll,Math.min(15000,1200*2**attempts));
    else if(!compact) box.append(h('button',{class:'btn sec small',text:t('Обновить'),onclick:()=>{
      attempts=0;
      render(status);
    }}));
  }
  async function poll() {
    if(!box.isConnected) return;
    attempts++;
    try {
      const {status}=await api.get('/games/'+game.id+'/check');
      if(!box.isConnected) return;
      game.fairStatus=status;
      render(status);
    } catch(e) {
      if(!box.isConnected) return;
      if([401,403,404].includes(e.status)) render('unavailable');
      else render(game.fairStatus || 'pending');
    }
  }
  render(game.fairStatus || 'pending');
  return box;
}
