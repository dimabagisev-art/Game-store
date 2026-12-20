import { S, prefs } from './state.js';
import { t } from './i18n.js';
import { h } from './ui.js';
import { sfx } from './sounds.js';

const soundKey=()=>'chess.sfx.'+S.me.id;
export function chessSound(name) {
  if(prefs.get(soundKey(),'1')==='1') sfx.play(name);
}
export function soundSwitch() {
  const btn=h('button',{class:'btn sec small'});
  function set(enabled) {
    btn.setAttribute('aria-pressed',String(enabled));
    btn.textContent=enabled?t('Звук включён'):t('Звук выключен');
  }
  set(prefs.get(soundKey(),'1')==='1');
  btn.onclick=()=>{
    const enabled=btn.getAttribute('aria-pressed')!=='true';
    prefs.set(soundKey(),enabled?'1':'0');
    set(enabled);
    if(enabled) chessSound('chessMove');
  };
  return btn;
}
export function announce(prev,next) {
  if(next.state==='finished' && prev.state!=='finished' && next.result!=='*') {
    return chessSound(next.result==='1/2-1/2'?'ok':(next.result==='1-0')===(next.color==='w')?'chessWin':'chessLoss');
  }
  if(next.moves.length<=prev.moves.length) return;
  const san=next.moves.at(-1);
  chessSound(next.check?'chessCheck':san.includes('x')?'chessTake':san.startsWith('O-O')?'chessCastle':'chessMove');
}

// Focus is a weak signal. Never inspect installed apps, tab URLs or window titles.
// Report at most one interval on each of the player's live, rated turns.
export function attentionWatcher(read) {
  let current=-1, sent=null;
  function update() {
    const g=read();
    if(!g.rated || g.pool==='daily' || g.state!=='active' || !g.legal.length) return;
    const ply=g.moves.length;
    if(current!==ply) { current=ply; sent=null; }
    const kind=document.hidden?'hidden':document.hasFocus()?'back':'blur';
    if(sent===kind || sent==='back' || (!sent && kind==='back') || (sent==='hidden' && kind==='blur')) return;
    sent=kind;
    fetch('/api/games/'+g.id+'/attention',{method:'POST',keepalive:true,credentials:'same-origin',
      headers:{'Content-Type':'application/json','X-Requested-With':'gamevault'},body:JSON.stringify({kind,ply})}).then(r=>r.text()).catch(()=>{});
  }
  document.addEventListener('visibilitychange',update);
  window.addEventListener('blur',update);
  window.addEventListener('focus',update);
  return {update,stop() {
    document.removeEventListener('visibilitychange',update);
    window.removeEventListener('blur',update);
    window.removeEventListener('focus',update);
  }};
}
