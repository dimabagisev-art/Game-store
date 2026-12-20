import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { Chess } from 'chess.js';
import { HttpError } from './util.js';

const pending = new Map();
const busy = () => new HttpError(503, 'Анализ временно недоступен. Повторите позже.');
const engine = createRequire(import.meta.url).resolve('stockfish');
const preload = fileURLToPath(new URL('./engine-local.cjs',import.meta.url));
const lan = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const mate = 100000;

// One short, isolated UCI job at a time. Only use the immutable, server-validated
// history. Never send names, account IDs, env secrets or user-supplied UCI input.
async function analyse(moves) {
  if (!moves.every(m=>lan.test(m.lan))) throw busy();
  const proc = spawn(process.execPath,['--require',preload,engine],{
    env:{NODE_ENV:'production'},stdio:['pipe','pipe','ignore'],
  });
  const kill = () => proc.kill('SIGKILL');
  const timer = setTimeout(kill,20000);
  proc.stdin.on('error',kill);
  const output = createInterface({input:proc.stdout});
  proc.once('error',()=>output.close());
  const lines = output[Symbol.asyncIterator]();
  async function read() {
    const next = await lines.next();
    if(next.done) throw busy();
    return next.value;
  }
  try {
    proc.stdin.write('uci\nsetoption name Hash value 8\nisready\n');
    while((await read())!=='readyok') { /* UCI handshake */ }
    const scores=[], history=[];
    const budget = Math.min(6500,Math.floor(650000/(moves.length+1)));
    for(let i=0;i<=moves.length;i++) {
      const chess=new Chess(i ? moves[i-1].fen : undefined);
      if(i===moves.length && chess.isGameOver()) {
        scores.push({cp:chess.isCheckmate() ? -mate : 0});
        break;
      }
      proc.stdin.write('position startpos'+(i?' moves '+history.join(' '):'')+'\ngo nodes '+budget+'\n');
      let cp;
      for(;;) {
        const line = await read();
        const match = line.match(/ score (cp|mate) (-?\d+) /);
        if(match && !/bound/.test(line)) {
          const value=Number(match[2]);
          cp=match[1]==='mate' ? Math.sign(value)*(mate-Math.abs(value)) : value;
        }
        if(!line.startsWith('bestmove ')) continue;
        const best=line.split(' ')[1];
        if(!lan.test(best) || cp===undefined) throw busy();
        const choices=chess.moves({verbose:true});
        const pick=choices.find(m=>m.lan===best);
        if(!pick) throw busy();
        scores.push({cp,best,san:pick.san,forced:choices.length===1,legal:choices.map(m=>m.lan)});
        break;
      }
      if(moves[i]) history.push(moves[i].lan);
    }
    return grade(moves,scores);
  } finally { clearTimeout(timer); output.close(); kill(); }
}

// Arena's own approximate score. Evaluate from the mover's perspective. Use
// a bounded scale to avoid huge swings between two already-winning positions.
function grade(moves,scores) {
  const odds=cp=>1/(1+Math.exp(-cp/270));
  const points=[[],[]];
  const rows=moves.map((m,i)=>{
    const before=scores[i], after=-scores[i+1].cp;
    const best=m.lan===before.best;
    const loss=best ? 0 : Math.max(0,before.cp-after);
    const drop=best ? 0 : Math.max(0,odds(before.cp)-odds(after));
    const sacrifice = moves[i+1]?.lan.slice(2,4)===m.lan.slice(2,4) && moves[i+1].gain-m.gain>=2;
    const mark=m.san.endsWith('#') ? '#' : before.forced ? '→'
      : best && sacrifice && after>90000 && before.cp>90000 ? '!!'
      : best && before.cp>90000 ? '!' : best ? '★'
      : before.cp>90000 && after<90000 && after<300 ? '×'
      : drop>=.27 ? '??' : drop>=.12 ? '?' : drop>=.045 ? '?!' : '✓';
    points[i%2].push(Math.exp(-4*drop)*100);
    return {mark,loss,cp:i%2?-after:after,best:before.best,san:before.san,
      legal:['??','?','?!','×'].includes(mark)?before.legal:undefined};
  });
  const accuracy=points.map(a=>a.length ? Math.round(10*a.reduce((v,n)=>v+n,0)/a.length)/10 : null);
  return {rows,accuracy,engine:'Stockfish 11'};
}

export async function review(db,uid,id) {
  const g=await db.get('SELECT state,moves,white_id,black_id,result FROM chess_games WHERE id=?',[id]);
  if (!g || ![g.white_id,g.black_id].includes(uid)) throw new HttpError(404,'Партия не найдена.');
  if (g.state!=='finished' || g.result==='*' || g.moves==='[]')
    throw new HttpError(409,'Разбор доступен после окончания партии.');
  const cached=await db.get('SELECT analysis FROM chess_reviews WHERE game_id=?',[id]);
  if (cached) return JSON.parse(cached.analysis);
  if(pending.has(id)) return pending.get(id);
  if(pending.size>=3) throw busy();
  const previous=Array.from(pending.values()).at(-1);
  const job=(async()=>{
    if(previous) await previous.catch(()=>{});
    const data=await analyse(JSON.parse(g.moves));
    await db.run('INSERT INTO chess_reviews(game_id,analysis) VALUES (?,?) ON CONFLICT(game_id) DO NOTHING',[id,JSON.stringify(data)]);
    return data;
  })().finally(()=>pending.delete(id));
  pending.set(id,job);
  return job;
}
