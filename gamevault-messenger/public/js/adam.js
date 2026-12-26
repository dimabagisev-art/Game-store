import {h,toast} from './ui.js';
import {t} from './i18n.js';
import {post} from './api.js';

export function regionLabel(code) {
  if(!code || !/^[A-Z]{2}$/.test(code)) return '';
  const flag=String.fromCodePoint(...[...code].map(c=>127397+c.charCodeAt(0)));
  try { return flag+' '+new Intl.DisplayNames([document.documentElement.lang],{type:'region'}).of(code); }
  catch { return flag+' '+code; }
}

export function regionOption(data) {
  let region;
  try { region=new Intl.Locale(navigator.language).region; } catch {}
  const box=h('div',{class:'adam-info'});
  const toggle=h('button',{type:'button',class:'btn small sec',onclick:async()=>{
    toggle.disabled=true;
    try {
      data.region=(await post('/games/region',{region:data.region?null:region})).region;
      render();
    } catch(e){toast(e.message);}
    finally {toggle.disabled=false;}
  }});
  function render(){
    toggle.textContent=data.region?t('Скрыть регион'):t('Показывать соперникам');
    box.replaceChildren(h('b',{text:regionLabel(data.region||region)}),
      h('span',{text:t('Регион браузера, может отличаться от страны проживания.')}),toggle);
  }
  if(!data.region && !/^[A-Z]{2}$/.test(region||'')) return null;
  render();
  return box;
}

export function fullscreenButton(read,win) {
  let active=false;
  const root=document.documentElement;
  const btn=h('button',{type:'button',class:'btn sec small adam-expand',onclick:async()=>{
    try {
      if(!document.fullscreenEnabled) {
        win.classList.toggle('expanded');
        update();
      } else if(document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch {toast(t('Полный экран недоступен'));}
  }});
  function update() {
    const expanded=document.fullscreenElement===root || win.classList.contains('expanded');
    const g=read();
    if(active && !expanded && g.rated && g.pool!=='daily' && g.state==='active' && !g.pause)
      post('/games/'+g.id+'/attention',{kind:'fullscreen',ply:g.moves.length}).catch(()=>{});
    active=expanded;
    btn.textContent=active?t('Свернуть'):t('На весь экран');
    btn.setAttribute('aria-pressed',String(active));
    win.classList.toggle('arena-full',active);
  }
  document.addEventListener('fullscreenchange',update);
  update();
  return {btn,stop(){
    document.removeEventListener('fullscreenchange',update);
    win.classList.remove('expanded','arena-full');
    if(active && document.fullscreenElement===root) document.exitFullscreen().catch(()=>{});
    if(active) update();
    btn.remove();
  }};
}

export function pauseInfo(game,clock) {
  const labels={match:t('Высокая доля первых вариантов'),segment:t('Сильный отрезок из восьми решений'),
    hard:t('Точные решения в сложных позициях'),tempo:t('Однообразное время размышления'),
    personal:t('Выше своего обычного уровня'),surge:t('Резкий скачок силы игры'),
    shift:t('Скачок по ходу партии'),group:t('Выше уровня группы по Elo'),
    return:t('Совпадения после возврата во вкладку'),fullscreen:t('Повторные выходы из полного экрана')};
  return h('div',{class:'adam-info hold',role:'status'},h('b',null,'Адам Протект · ',clock),
    h('span',{text:t('Часы остановлены. Партия продолжится автоматически. Это проверка, а не решение о нарушении.')}),
    h('span',{text:game.pause.signals.map(x=>labels[x]).filter(Boolean).join(' · ')}));
}
