import { Chess } from 'chess.js';
import { withEngine } from './chess-uci.js';
import { control } from './chess-league.js';

// Examine only positions *before moves already played*. Do not give a UCI
// line, score of the position, or an alternative move to either client.
const moveFormat=/^[a-h][1-8][a-h][1-8][qrbn]?$/;
const limit=96;

export function samplePlies(count) {
  if(count<=8) return [];
  if(count<=8+limit) return Array.from({length:count-8},(_,i)=>i+8);
  // Keep the last 48 plies and sample earlier turns in white/black pairs.
  const late=count-48;
  const earlier=Array.from({length:24},(_,i)=>8+2*Math.floor(i*Math.floor((late-8)/2)/24));
  return [...earlier.flatMap(i=>[i,i+1]),...Array.from({length:48},(_,i)=>late+i)];
}

function candidates(moves,pace) {
  const tc=control(pace), clock=[tc.ms,tc.ms];
  const selected=new Set(samplePlies(moves.length));
  const result=[];
  for(const [i,m] of moves.entries()) {
    if(!moveFormat.test(m.lan)) throw Error('Invalid recorded chess move');
    const remaining=clock[i%2]-m.ms;
    clock[i%2]=remaining+tc.inc;
    if(!selected.has(i)) continue;
    if(tc.pool!=='daily' && remaining<Math.min(15000,tc.ms*.08)) continue;
    const chess=new Chess(moves[i-1].fen);
    if(chess.isCheck() || m.san.endsWith('#')) continue;
    const options=chess.moves();
    if(options.length<6) continue;
    if(m.san.includes('x') && m.lan.slice(2,4)===moves[i-1].lan.slice(2,4)) continue;
    result.push({ply:i,choices:options.length,quiet:!/[x+#=]/.test(m.san)});
  }
  return result;
}

// Use the two best lines from a *completed* search depth. If the played
// move is outside both, measure its value under a restricted root search.
async function search(write,read,position,nodes,only) {
  write(position+'\ngo nodes '+nodes+(only?' searchmoves '+only:'')+'\n');
  const byDepth=new Map();
  for(;;) {
    const s=await read();
    if(s.startsWith('bestmove ')) {
      const chosen=s.split(' ')[1];
      for(const pair of [...byDepth.values()].reverse()) {
        if(pair[0]?.move===chosen && (only || pair[1])) return pair;
      }
      return null; // A truncated search is not evidence.
    }
    if(/bound/.test(s)) continue;
    const info=s.match(/^info depth (\d+).*? multipv ([12]) score (cp|mate) (-?\d+).*? pv ([a-h][1-8][a-h][1-8][qrbn]?)/);
    if(!info) continue;
    const [,depth,n,type,value,move]=info;
    if(!byDepth.has(depth)) byDepth.set(depth,[]);
    byDepth.get(depth)[Number(n)-1]={move,cp:type==='mate'?Math.sign(Number(value))*10000:Number(value)};
  }
}

async function evaluate(write,read,history,info,nodes) {
  const {ply,choices,quiet}=info;
  const played=history[ply];
  const position='position startpos moves '+history.slice(0,ply).join(' ');
  const pair=await search(write,read,position,nodes);
  if(!pair || Math.abs(pair[0].cp)>600) return null;
  const [first,second]=pair;
  const hit=played===first.move;
  const value=pair.find(p=>p.move===played) ||
    (await search(write,read,position,Math.floor(nodes*.55),played))?.[0];
  if(value?.move!==played) return null;
  const gap=first.cp-second.cp;
  return {ply,choices,hit,loss:Math.min(500,Math.max(0,first.cp-value.cp)),
    critical:quiet && choices>=14 && gap>=40 && Math.abs(first.cp)<=350};
}

export async function scanMoves({moves,pace,finished,cache={},recheck=false}) {
  const input=candidates(moves,pace);
  const history=moves.map(m=>m.lan);
  const work=input.filter(({ply})=>finished || !(ply in cache));
  const final=[];
  // Keep jobs short on small deployments. Foreground game reviews can run
  // between batches. New games and clock updates never wait for a search.
  for(let start=0;start<work.length;start+=24) {
    await withEngine(async(write,read)=>{
      write('setoption name MultiPV value 2\n');
      const batch=work.slice(start,start+24);
      for(const info of batch) {
        if(!(info.ply in cache)) cache[info.ply]=await evaluate(write,read,history,info,2600);
      }
      if(!finished) return;
      write('ucinewgame\n');
      for(const info of batch) {
        const prev=cache[info.ply];
        const deep=await evaluate(write,read,history,info,recheck?14500:7400);
        if(!deep) continue;
        // Agreement requires the actual move to rank first at *both* budgets.
        final.push({...deep,confirmed:deep.hit && !!prev?.hit});
      }
    });
  }
  const rows=finished?final:input.map(({ply})=>cache[ply]).filter(Boolean);
  return {rows,cache:finished?null:cache};
}
