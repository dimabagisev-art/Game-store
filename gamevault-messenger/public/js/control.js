const el=id=>document.getElementById(id);
const show=(id,visible)=>{el(id).hidden=!visible;};
const say=(id,text)=>{el(id).textContent=text;};
const labels={maintenance:'Технические работы',blackout:'Закрыть бессрочно',open:'Сайт открыт',policy:'Настройки античита'};
let state,mode,prepared,closed,recovery=false,busy=false;
const fail=msg=>say('error',msg);

async function request(route,body){
  const response=await fetch('/control/'+route,{cache:'no-store',...(body?{
    method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'gamevault'},
    body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok){
    const msg=response.status===429?'Слишком много попыток. Повторите через пять минут.':
      response.status===409?'Состояние изменилось или истекли 10 минут. Обновите страницу и начните заново.':
      data.code==='code_used'?'Этот код уже использован. Дождитесь нового кода в приложении.':
      data.code==='key_required'?'Проверьте ключ закрытия. Он нужен при изменении сети, браузера или способа входа.':
      response.status===403?'Проверьте пароль и код 2FA.':data.error||'Не удалось получить ответ сервера.';
    throw Object.assign(new Error(msg),{code:data.code,status:response.status});
  }
  return data;
}

function clearSensitive(){
  el('access').reset();
  say('secret','');
  say('copied','');
  prepared=null;
}
function page(name,title,description){
  fail('');
  for(const id of ['home','prepare','access']) show(id,name===id);
  show('back',!closed && name!=='home' && state.totp);
  say('title',title);
  say('status',description);
}
function home(){
  clearSensitive();
  mode='open';
  page('home','Управление сайтом',state.totp?'Сайт доступен. Выберите действие.':
    'Сначала включите 2FA в настройках безопасности аккаунта и сохраните резервные коды.');
  for(const id of ['blackout','maintenance','savePolicy']) el(id).disabled=!state.totp;
  el('policy').value=state.policy;
  el('sensitivity').value=state.sensitivity;
}
function factors(){
  const needKey=closed && (state.keyRequired||recovery);
  show('backup',needKey);
  el('key').required=needKey;
  show('emergency',recovery);
  el('recovery').required=recovery;
  show('authenticator',!recovery);
  el('otp').required=!recovery;
  show('switch',closed);
  say('switch',recovery?'Использовать приложение 2FA':'Нет доступа к приложению 2FA?');
  say('reason',recovery?'Вместе с резервным кодом 2FA всегда нужен ключ закрытия.':
    'Изменились сеть, браузер или устройство. Введите ключ, сохранённый при закрытии.');
}
function access(){
  const closing=!closed && mode!=='open';
  page('access',closed?'Открыть сайт':closing?labels[mode]:'Сохранить настройки',
    closed?'Используйте пароль владельца, который закрыл сайт. После открытия для входа в аккаунт может понадобиться авторизация.':
    closing?'Шаг 2 из 2. Звонки прервутся, часы партий остановятся. Для открытия нажмите «Вход владельца» на главной странице.':
    el('policy').selectedOptions[0].text+' · '+el('sensitivity').selectedOptions[0].text);
  show('match',closing);
  el('confirm').required=closing;
  el('submit').classList.toggle('danger',closing);
  say('submit',closed?'Открыть сайт':closing?'Закрыть сайт':'Сохранить настройки');
  factors();
}
async function prepare(nextMode){
  if(busy) return;
  busy=true;
  fail('');
  try{
    prepared=await request('prepare',{mode:nextMode,revision:state.revision});
    mode=nextMode;
    page('prepare',labels[mode],'Шаг 1 из 2. До подтверждения сайт останется открытым.');
    say('secret',prepared.key);
    say('remainder','Подтвердите закрытие в течение 10 минут. '+(state.remaining?
      'Осталось резервных кодов 2FA — '+state.remaining+'.':
      'Резервные коды 2FA закончились. Рекомендуем обновить их перед закрытием.'));
  } catch(e){fail(e.message);}
  finally {busy=false;}
}

el('maintenance').onclick=()=>prepare('maintenance');
el('blackout').onclick=()=>prepare('blackout');
el('savePolicy').onclick=()=>{if(!busy){mode='open';access();}};
el('back').onclick=()=>{if(!busy) home();};
el('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(prepared.key);say('copied','Скопировано. Сохраните ключ в менеджере паролей.');}
  catch{say('copied','Выделите ключ и скопируйте вручную.');}
};
el('download').onclick=()=>{
  const file=new Blob(['GameVault · '+location.origin+'/control\n'+new Date().toISOString()+'\n\n'+prepared.key+
    '\n\nКлюч подходит только для текущего закрытия сайта. Храните его отдельно от пароля и кодов 2FA.'],{type:'text/plain;charset=utf-8'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(file);
  link.download='GameVault-key-'+prepared.expires+'.txt';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),15000);
  say('copied','Проверьте, что файл сохранился. В нём открытый текст ключа.');
};
el('next').onclick=()=>{
  say('secret','');
  access();
  el('confirm').focus();
};
el('switch').onclick=()=>{
  if(busy) return;
  recovery=!recovery;
  el('otp').value=el('recovery').value='';
  fail('');
  factors();
};
el('access').onsubmit=async event=>{
  event.preventDefault();
  if(busy) return;
  fail('');
  const confirm=el('confirm').value.toLowerCase();
  if(prepared && confirm!==prepared.key.slice(-6)) return fail('Последние 6 символов не совпадают. Проверьте сохранённый ключ.');
  const data={revision:state.revision,password:el('password').value,code:el(recovery?'recovery':'otp').value.trim()};
  if(closed) Object.assign(data,{recovery,key:el('key').value});
  else if(prepared) Object.assign(data,prepared,{mode,confirm});
  else Object.assign(data,{mode:'open',policy:el('policy').value,sensitivity:el('sensitivity').value});
  busy=el('submit').disabled=true;
  try {
    await request(closed?'open':'update',data);
    clearSensitive();
    location.replace(closed?'/':mode==='open'?'/control#saved':'/');
  } catch(e){
    if(e.code==='key_required'){state.keyRequired=true;factors();}
    fail(e.message);
    busy=el('submit').disabled=false;
  } finally {
    for(const id of ['password','otp','recovery','key']) el(id).value='';
  }
};

window.addEventListener('pagehide',clearSensitive);
window.addEventListener('pageshow',event=>{if(event.persisted) location.reload();});
try {
  state=await request('state');
  closed=state.mode!=='open';
  say('badge',closed?'Закрыт':'Открыт');
  el('badge').classList.toggle('closed',closed);
  if(closed) access();
  else{
    home();
    if(location.hash==='#saved'){
      say('status','Настройки Адам Протекта сохранены. Сайт открыт.');
      history.replaceState(null,'','/control');
    }
    for(const item of state.history){
      const row=document.createElement('li'),time=document.createElement('time');
      time.textContent=new Date(item.at).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
      row.append(item.action==='blackout'?'Бессрочное закрытие':labels[item.action],time);
      el('history').append(row);
    }
    if(!state.history.length) say('history','Действий пока нет.');
  }
} catch(e){
  say('badge','Нет доступа');
  say('status',e.status===403?'Войдите на главной странице как владелец и откройте панель через настройки администратора.':
    'Не удалось загрузить панель. Проверьте соединение и обновите страницу.');
}
