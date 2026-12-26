import {bad,HttpError} from './util.js';
import {tag} from './access.js';

export function numberOf(raw){
  const value=typeof raw==='string'?raw.replace(/[ ()-]/g,''):'';
  if(!/^\+[1-9]\d{7,14}$/.test(value)) throw bad('Введите номер с кодом страны.','phone');
  return value;
}

// SMS is opt-in. Never send a request or incur SMS costs without explicit configuration.
export async function verifyPhone(cfg,phone,code=null){
  const unavailable=()=>new HttpError(503,'Подтверждение телефона недоступно.');
  if(!cfg.phoneRequired) throw unavailable();
  const check=code!==null;
  if(check && (typeof code!=='string'||!/^\d{4,10}$/.test(code))) throw bad('Проверьте код из SMS.','sms');
  const {account,token,service}=cfg.sms;
  const suffix=check?'VerificationCheck':'Verifications';
  const body=new URLSearchParams(check?{To:phone,Code:code}:{To:phone,Channel:'sms'});
  let result;
  try{
    const response=await (cfg.smsFetch||fetch)('https://verify.twilio.com/v2/Services/'+service+'/'+suffix,{
      method:'POST',headers:{Authorization:'Basic '+Buffer.from(account+':'+token).toString('base64')},
      body,redirect:'error',signal:AbortSignal.timeout(9000)});
    if(response.status===429) throw new HttpError(429,'Слишком много запросов. Попробуйте позже.');
    if(check && [400,404].includes(response.status)) throw bad('Проверьте код из SMS.','sms');
    if(!response.ok) throw unavailable();
    result=await response.json();
  }catch(e){throw e instanceof HttpError?e:unavailable();}
  if(result?.to!==phone||result.service_sid!==service) throw unavailable();
  if(check && result.status!=='approved') throw bad('Проверьте код из SMS.','sms');
  if(!check && result.status!=='pending') throw unavailable();
  return tag(cfg,'phone',phone);
}
