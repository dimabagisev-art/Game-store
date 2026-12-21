import { h, icon } from './ui.js';
import { t } from './i18n.js';
import { fmtDt } from './labels.js';
import { checkText, waitingForCheck } from './arena-checks.js';
import * as api from './api.js';

function signalText(signals) {
  const labels={focus:t('Вкладка часто скрывалась'),illegal:t('Повторные недопустимые ходы'),
    timing:t('Ровные интервалы в нескольких партиях'),fair:t('Совпало несколько признаков')};
  return Object.entries(signals).map(([k,n])=>labels[k]+(n>1?' × '+n:'')).join(' · ');
}
function receipt(row) {
  const line=(title,value)=>h('div',{class:'fp-pair'},h('span',{text:title}),h('b',{text:value}));
  const observed=signalText(row.signals);
  return h('article',{class:'own-receipt'},
    h('div',{class:'fp-pair'},h('strong',{text:'@'+row.white+' · @'+row.black}),h('b',{text:row.pace})),
    h('div',{class:'hint',text:fmtDt(row.at)}),
    h('strong',{text:checkText(row.status)}),
    line(t('Готово отчётов'),row.reports+' / 2'),
    row.checked?line(t('Завершено'),fmtDt(row.checked)):null,
    row.decisions.length?line(t('Учтено ходов за белых и чёрных'),row.decisions.join(' / ')):null,
    observed?h('div',{class:'own-signal',text:observed}):null);
}

// Keep these receipts separate from the moderation queue, including its
// search, pagination and actions. Never offer an action on a participant's game.
export function myChecks() {
  const root=h('details',{class:'own-checks',hidden:true});
  let revision=0,timer;
  async function refresh(attempt=0) {
    const version=++revision;
    clearTimeout(timer);
    try {
      const {items}=await api.get('/admin/games/mine');
      if(version!==revision || !root.isConnected) return;
      const last=items[0];
      root.hidden=!last;
      if(!last) return;
      const n=Object.values(last.signals).reduce((sum,count)=>sum+count,0);
      const summary=h('summary',null,icon('shield'),h('div',null,
        h('strong',{text:t('Мои партии')}),
        h('div',{class:'hint',text:fmtDt(last.at)+' · '+checkText(last.status)})),
        n?h('b',{text:t('Автосигналы · {n}',{n})}):null,icon('down'));
      const info=h('details',{class:'own-info',open:root.querySelector('.own-info')?.open},
        h('summary',{text:t('Только просмотр · Как проходит проверка')}),
        h('div',{class:'hint',text:t('Последние 20 рейтинговых партий. Только просмотр. По вашей партии решение принимает другой модератор.')}),
        h('div',{class:'hint',text:t('Автосигнал не доказывает нарушение. Скрытие вкладки учитывается отдельно от качества ходов.')}),
        h('div',{class:'hint',text:t('Для оценки одного игрока нужно не менее {n} подходящих ходов.',{n:last.minimum})}));
      root.replaceChildren(summary,h('div',{class:'own-body'},info,items.map(receipt)));
      if(items.some(r=>waitingForCheck(r.status)) && attempt<6) {
        timer=setTimeout(()=>{ if(root.isConnected) refresh(attempt+1); },Math.min(15000,2000*2**attempt));
      }
    } catch {
      if(version!==revision || !root.isConnected) return;
      root.hidden=false;
      root.replaceChildren(h('summary',null,icon('shield'),h('div',null,h('strong',{text:t('Мои партии')}),
        h('div',{class:'hint',text:t('Статус проверки недоступен')}))),
        h('button',{class:'btn sec small',text:t('Повторить'),onclick:()=>refresh()}));
    }
  }
  return {root,refresh};
}
