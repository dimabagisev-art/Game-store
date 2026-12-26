import { state } from './control.js';

export const permitsReports = s => ['report','freeze'].includes(s.policy);

// A pattern must involve actual play. Browser events cannot trigger a hold alone.
export function evaluateRisk(report,s,exits) {
  const {details:d,summary,priority}=report;
  const ids=new Set(d.signals.map(x=>x.id));
  const matches=ids.has('match') || ids.has('segment');
  const change=['personal','group','shift','surge'].some(k=>ids.has(k));
  const repeatedExit=exits>=3 && matches && change && summary.n>=8;
  if(repeatedExit) d.signals.push({id:'fullscreen',points:4});
  d.fullscreenExits=exits;
  d.sensitivity=s.sensitivity;
  const score=priority==null?0:Math.min(100,priority+(repeatedExit?4:0));
  if(priority!=null) report.priority=score;
  const corroborated=ids.has('hard') || ids.has('tempo') || ids.has('return') || repeatedExit;
  // New accounts may lack a peer group. Require a longer sequence and
  // independent timing plus focus evidence in that case.
  const noBaseline=!d.own && !d.group && !change && matches && summary.n>=10 &&
    ids.has('hard') && ids.has('tempo') && ids.has('return') && d.reliable && score>=52;
  const elevated=s.sensitivity==='high' && summary.n>=8 && score>=52 &&
    change && matches && corroborated && d.reliable;
  return permitsReports(s) && (report.alert || elevated || noBaseline) &&
    (s.sensitivity!=='low' || (score>=75 && summary.n>=12));
}

export async function holdGame(tx,game,reports) {
  const suspect=reports.find(r=>r.alert);
  if(!suspect || game.state!=='active' || !game.rated || game.hold_until || game.pace.endsWith('d')) return;
  const s=await state(tx);
  if(s.mode!=='open' || s.policy!=='freeze') return;
  const now=Date.now(), shift=value=>new Date(Date.parse(value)+45000).toISOString();
  if(Date.parse(game.deadline)<=now) return;
  const reasons=JSON.stringify({player:suspect.uid,signals:suspect.details.signals.map(x=>x.id)});
  // Shift both ends of the turn by the same interval, preserving elapsed time.
  const result=await tx.run(`UPDATE chess_games SET hold_until=?,hold_reason=?,deadline=?,updated_at=?,version=version+1
    WHERE id=? AND version=? AND state='active' AND hold_until IS NULL`,
    [new Date(now+45000).toISOString(),reasons,shift(game.deadline),shift(game.updated_at),game.id,game.version]);
  return !!result.changes;
}
