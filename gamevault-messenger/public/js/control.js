const el=id=>document.getElementById(id);
const form=document.querySelector('form');
async function request(route,body){
  const r=await fetch('/control/'+route,body?{method:'POST',headers:{'Content-Type':'application/json',
    'X-Requested-With':'gamevault'},body:JSON.stringify(body)}:{});
  const data=await r.json();
  if(!r.ok) throw Error(data.error);
  return data;
}
try {
  const state=await request('state'), closed=state.mode!=='open';
  el('settings').hidden=closed;
  el('backup').hidden=!closed;
  form.hidden=!closed && !state.totp;
  el('status').textContent=closed?'Открыть сайт может только владелец, который его закрыл.':
    state.totp?'Сайт работает. Изменения вступят в силу сразу.':'Сначала включите 2FA в настройках аккаунта.';
  const button=form.querySelector('button');
  if(closed) button.textContent='Открыть сайт';
  else {
    el('policy').value=state.policy;
    el('sensitivity').value=state.sensitivity;
    el('mode').onchange=()=>{
      const close=el('mode').value!=='open';
      el('warning').hidden=!close;
      el('saved').checked=false;
      el('saved').required=close;
      el('secret').textContent=close?Array.from(crypto.getRandomValues(new Uint8Array(24)),
        v=>v.toString(16).padStart(2,'0')).join(''):'';
      button.textContent=close?'Закрыть сайт':'Применить';
    };
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    button.disabled=true;
    try {
      await request(closed?'open':'update',{mode:el('mode').value,revision:state.revision,
        policy:el('policy').value,sensitivity:el('sensitivity').value,
        password:el('password').value,code:el('otp').value,
        key:closed?el('key').value.trim():el('secret').textContent});
      location.replace(closed?'/':'/control');
    } catch(e){el('error').textContent=e.message;button.disabled=false;}
    finally {el('password').value=el('otp').value='';}
  };
} catch {el('status').textContent='Войдите на сайт как владелец и повторите попытку.';}
