// Transparent triage for reviewers. No labels of guilt are available. Never
// treat reports, sanctions, high Elo or changes of focus as training labels.
export const MIN_DECISIONS=6;
const percent=(n,d)=>d?Math.round(100*n/d):null;
const sum=(items,key)=>items.reduce((n,x)=>n+Number(x[key]||0),0);
function median(values) {
  if(!values.length) return null;
  const sorted=[...values].sort((a,b)=>a-b);
  return Math.round((sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2);
}

// Build an online reference from *earlier* finished, rated games only.
// Similar rating, same time-control family, no current participants in the
// population, and limited contributions per player to reduce farming.
export async function history(db,{id,uid,opponent,pool,elo,started}) {
  const cutoff=new Date(Date.parse(started)-30*86400000).toISOString();
  const where=` FROM chess_fair_reports r JOIN chess_games g ON g.id=r.game_id
    WHERE r.pool=? AND r.finished=1 AND g.rated=1 AND r.game_id<>?
      AND r.ended_at<? AND r.ended_at>=? AND r.priority IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM chess_cases c WHERE c.game_id=r.game_id
        AND c.player_id=r.player_id AND c.status IN ('open','limited'))`;
  const args=[pool,id,started,cutoff];
  const own=await db.all('SELECT r.summary,r.elo,r.ended_at,g.pace'+where+
    ' AND r.player_id=? ORDER BY r.ended_at DESC LIMIT 12',[...args,uid]);
  const prior=own.map(row=>({...JSON.parse(row.summary),elo:row.elo,at:row.ended_at,pace:row.pace}));
  // Длинная личная история (до 40 партий за 120 дней) нужна для поиска скачка силы игры: короткого окна для этого мало.
  const longCut=new Date(Date.parse(started)-120*86400000).toISOString();
  const longRows=await db.all('SELECT r.summary,r.ended_at'+where+' AND r.player_id=? ORDER BY r.ended_at DESC LIMIT 40',
    [pool,id,started,longCut,uid]);
  const long=longRows.map(row=>({...JSON.parse(row.summary),at:row.ended_at}));
  if(elo==null) return {prior,long,others:[]};
  const rows=await db.all('SELECT r.summary,r.player_id'+where+
    ` AND r.elo BETWEEN ? AND ? AND g.white_id NOT IN (?,?) AND g.black_id NOT IN (?,?)
      ORDER BY r.ended_at DESC LIMIT 240`,
    [...args,elo-200,elo+200,uid,opponent,uid,opponent]);
  const used=new Map(), others=[];
  for(const row of rows) {
    const k=row.player_id;
    if((used.get(k)||0)>=3) continue;
    used.set(k,(used.get(k)||0)+1);
    others.push(JSON.parse(row.summary));
  }
  return {prior,long,others:used.size>=10 && others.length>=15?others:[],peers:used.size};
}

// Two beta-binomial estimates: decisions with a large engine preference
// for a quiet move and other eligible positions. Shrink small samples and
// account for a change in the mix of positions in the current game.
export function reference(data,now) {
  const n=sum(data,'n');
  if(data.length<3 || n<24 || !now.n) return null;
  const strong=sum(data,'critical'), hard=sum(data,'criticalHits'), hits=sum(data,'hits');
  const overall=(hits+2)/(n+4);
  const pHard=(hard+8*overall)/(strong+8);
  const pRest=(hits-hard+8*overall)/(n-strong+8);
  const expected=(pHard*now.critical+pRest*(now.n-now.critical))/now.n;
  const observed=now.hits/now.n;
  // Penalize noisy histories and small samples. This is not a p-value.
  const spread=Math.sqrt(data.reduce((s,x)=>s+(x.hits/x.n-overall)**2,0)/data.length);
  const noise=Math.sqrt(Math.max(.12,expected*(1-expected))*(1/n+1/now.n)+spread**2);
  return {games:data.length,n,match:percent(hits,n),expected:Math.round(100*expected),
    loss:median(data.map(x=>x.loss)),delta:Math.round(100*(observed-expected)),
    unusual:observed-expected>=.23 && observed-expected>=1.65*noise};
}

// Скачок силы игры. Сравниваем качество ходов (средняя потеря в сотых пешки; меньше = сильнее) с собственной историей игрока
// на логарифмической шкале: «в десять раз хуже» и «в двадцать раз лучше» — один и тот же масштаб. Единичная партия шумная, поэтому
// требуем длинную историю, учитываем её разброс (устойчивая оценка по медиане и MAD) и шум самой партии.
// Это повод для проверки человеком, а не доказательство: реальное быстрое взросление игрока тоже бывает.
export const SURGE={minGames:5,minMoves:12,minRatio:2.5,z:3,trendZ:2,floor:5};
const lg=x=>Math.log(Math.max(x,SURGE.floor));
export function surge(long,now) {
  const base=long.filter(r=>r.n>=8 && r.loss!=null);
  if(!now.n || now.n<SURGE.minMoves || now.loss==null) return null;
  const measure=(older)=>{
    if(older.length<SURGE.minGames) return null;
    const logs=older.map(r=>lg(r.loss)), mid=logs.slice().sort((a,b)=>a-b)[Math.floor((logs.length-1)/2)];
    const mad=logs.map(x=>Math.abs(x-mid)).sort((a,b)=>a-b)[Math.floor((logs.length-1)/2)];
    return {mid,sigma:Math.max(1.4826*mad,.25)};
  };
  const ref=measure(base);
  if(!ref) return null;
  const noise=now.n?2.25/now.n:0; // у потерь «тяжёлый хвост»: разброс логарифма среднего ≈ 1,5/√n
  const zOf=(loss,n)=>(ref.mid-lg(loss))/Math.sqrt(ref.sigma**2+2.25/n);
  const z=zOf(now.loss,now.n);
  const ratio=Math.max(base.length?Math.exp(ref.mid)/Math.max(now.loss,SURGE.floor):1,0);
  // Устойчивость: ещё и две-три предыдущие партии лучше обычного (сравнение с более ранней историей без них).
  const recent=base.slice(0,3), older=measure(base.slice(3));
  let trendGames=0;
  if(older) {
    const zr=l=>(older.mid-lg(l.loss))/Math.sqrt(older.sigma**2+2.25/Math.max(l.n,1));
    trendGames=recent.filter(l=>zr(l)>=SURGE.trendZ).length;
  }
  const unusual=ratio>=SURGE.minRatio && z>=SURGE.z;
  const trend=unusual && trendGames>=2 || (z>=SURGE.trendZ && ratio>=2 && trendGames>=3);
  return {games:base.length,baseline:Math.round(Math.exp(ref.mid)),current:Math.round(now.loss),
    ratio:Math.round(ratio*10)/10,z:Math.round(z*10)/10,trendGames,unusual,trend,noise:Math.round(Math.sqrt(noise)*100)/100};
}

function streak(rows) {
  let best=0,run=0,previous=-1,at=null;
  for(const r of rows) {
    run=r.hit ? (r.ply===previous+2?run:0)+1 : 0;
    previous=r.ply;
    if(run>best) { best=run; at=r.ply; }
  }
  return {length:best,at};
}
function turningPoint(rows) {
  // Search for a change *inside* a game, including a burst that ends early.
  let best=null;
  for(let i=4;i+4<=rows.length;i++) {
    const a=rows.slice(Math.max(0,i-8),i), b=rows.slice(i,i+4);
    if(b[3].ply-b[0].ply>12) continue;
    const earlier=percent(sum(a,'hit'),a.length), later=percent(sum(b,'hit'),4);
    const gain=later-earlier;
    const improvement=(sum(a,'loss')/a.length)-(sum(b,'loss')/4);
    if(gain>=50 && improvement>=35 && later>=75 && gain>(best?.gain||0)) {
      best={ply:b[0].ply,earlier,later,gain};
    }
  }
  return best;
}

// A long mediocre start can mask a sudden change in the middle. Keep the
// strongest compact eight-decision segment and require hard, quiet choices.
// A brief run (or eight easy moves) can prompt observation but not this signal.
function sustainedChange(rows) {
  let best=null;
  for(let i=6;i+8<=rows.length;i++) {
    const before=rows.slice(Math.max(0,i-8),i), after=rows.slice(i,i+8);
    if(after[7].ply-after[0].ply>22 || before.at(-1).ply-before[0].ply>22
      || after[0].ply-before.at(-1).ply>6) continue;
    const hits=sum(after,'hit'), hard=after.filter(r=>r.critical);
    const earlier=percent(sum(before,'hit'),before.length);
    const gain=percent(hits,8)-earlier;
    if(hits<7 || earlier>38 || after.some(r=>r.loss>35) ||
       sum(before,'loss')/before.length-sum(after,'loss')/8<35 ||
       sum(hard,'hit')<3 || percent(sum(hard,'hit'),hard.length)<80) continue;
    if(!best || gain>best.gain) best={ply:after[0].ply,last:after[7].ply,hits,earlier,
      later:percent(hits,8),gain,verified:sum(after,'confirmed')};
  }
  return best;
}

export function assess({moves,rows,white,elo,pool,pace,finished,events=[],prior=[],long=[],others=[],peers=0}) {
  const mine=rows.filter(r=>(r.ply%2===0)===white);
  const liveClock=pool!=='daily';
  const n=mine.length;
  const seconds=mine.map(r=>moves[r.ply].ms);
  const tempo=liveClock?median(seconds):null;
  const jitter=tempo==null?null:median(seconds.map(v=>Math.abs(v-tempo)));
  const critical=mine.filter(r=>r.critical);
  const close=mine.filter(r=>r.loss<=35).length;
  const summary={
    n,hits:sum(mine,'hit'),critical:critical.length,criticalHits:sum(critical,'hit'),close,
    loss:n?Math.round(sum(mine,'loss')/n):null,tempo,
    errors:mine.filter(r=>r.loss>=120).length,
  };
  const own=reference(prior,summary);
  const jump=surge(long,summary);
  const group=peers>=10 && others.length>=15?reference(others,summary):null;
  if(group) group.players=peers;
  const timed=prior.filter(r=>r.pace===pace && r.tempo!=null);
  if(own) own.tempo=timed.length>=3?median(timed.map(r=>r.tempo)):null;
  const run=streak(mine), segment=sustainedChange(mine);
  const shift=segment || turningPoint(mine);
  const matches=percent(summary.hits,n), hardRate=percent(summary.criticalHits,summary.critical);
  const hidden=new Map(events.filter(e=>e.kind==='hidden' && e.ms>=2000).map(e=>[e.ply,e]));
  const afterReturn=mine.filter(r=>{
    const m=moves[r.ply], event=hidden.get(r.ply);
    if(!m.at || !event?.returnedAt || !r.hit || !liveClock) return false;
    const delay=Date.parse(m.at)-Date.parse(event.returnedAt);
    return delay>=0 && delay<=4000;
  });
  const verified=finished?sum(mine,'confirmed'):null;
  const reliable=!finished || (verified>=Math.ceil(summary.hits*.66) && (!segment || segment.verified>=6));
  const timing=liveClock && n>=8 && tempo>=1600 && jitter<=Math.max(135,tempo*.06)
    && seconds.filter(v=>Math.abs(v-tempo)<=Math.max(220,tempo*.10)).length>=n*.8;
  const hard=!!segment || (summary.critical>=3 && hardRate>=80);
  const strong=n>=6 && matches>=75 && percent(close,n)>=83;
  const recurring=afterReturn.length>=3 && afterReturn.length*3>=n;
  const signals=[];
  const add=(id,points)=>signals.push({id,points});
  if(segment) add('segment',segment.hits===8?18:12);
  else if(strong) add('match',matches>=90?18:12);
  if(run.length>=4) add('run',run.length>=7?12:7);
  if(hard) add('hard',14);
  if(own?.unusual) add('personal',22);
  if(jump?.unusual) add('surge',jump.ratio>=6?26:20);
  if(jump?.trend) add('trend',10);
  if(group?.unusual) add('group',12);
  if(shift) add('shift',16);
  if(timing) add('tempo',10);
  if(recurring) add('return',12);
  const raw=sum(signals,'points');
  // First watch can start after three unusual decisions. Do not turn this,
  // the initial rating, or one winning streak into a moderation decision.
  const watch=run.length>=3 && (elo!=null && elo<=600 || own?.unusual || group?.unusual || run.length>=5 || hard);
  const priority=n<MIN_DECISIONS ? null : Math.min(reliable?100:45,raw);
  const change=own?.unusual || group?.unusual || !!shift || !!jump?.unusual;
  const alert=!!((strong || segment) && reliable && priority>=60 && change && (timing || recurring || hard) &&
    (finished || n>=10));
  // Очень резкий скачок силы + заметная доля совпадений с движком — достаточно для автожалобы даже без «серии» и однообразного темпа.
  const surgeAlert=!!(jump?.unusual && jump.ratio>=4 && matches>=60 && reliable && finished && priority>=50);
  const alertFinal=alert || surgeAlert;
  const watched=!!(alertFinal || watch || shift || jump?.unusual || (strong && change));
  const moments=mine.filter(r=>r.ply===shift?.ply || r.ply===run.at || (r.hit && r.critical) || afterReturn.includes(r))
    .map(r=>({ply:r.ply,critical:r.hit&&r.critical,returned:afterReturn.includes(r),shift:r.ply===shift?.ply,
      run:run.length>=3 && r.ply===run.at,confirmed:finished?!!r.confirmed:null}))
    .filter(r=>r.returned || r.shift || r.run || r.critical);
  // Preserve the turning point even when many later moves also qualify.
  if(moments.length>16) {
    const pivot=moments.find(m=>m.shift);
    moments.splice(0,moments.length-16);
    if(pivot && !moments.includes(pivot)) moments[0]=pivot;
  }
  const total=white?Math.ceil(moves.length/2):Math.floor(moves.length/2);
  return {summary,priority,watched,alert:alertFinal,details:{version:1,finished,elo,pool,pace,
    total,excluded:total-n,matches,hardRate,near:percent(close,n),run,shift,jitter,verified,reliable,
    own,group,surge:jump,afterReturn:afterReturn.length,signals,moments,
    recent:prior.slice(0,6).map(r=>({at:r.at,pace:r.pace,n:r.n,match:percent(r.hits,r.n),elo:r.elo,loss:r.loss}))}};
}
