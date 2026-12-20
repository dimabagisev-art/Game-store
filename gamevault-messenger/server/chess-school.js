import { compositions } from './chess-positions.js';
import { Chess } from 'chess.js';
import { bad, HttpError, nowIso } from './util.js';
import { ratePuzzle } from './chess-league.js';

// Each lesson is a line to rehearse, not a claim that every move is optimal.
// The player plays the indicated colour. Replies are part of the lesson.
const lessons = new Map();
function line(id,color,san,fen) {
  const game=new Chess(fen);
  const moves=san.split(' ').map(token=>game.move(token));
  const steps=[];
  for(const [i,m] of moves.entries()) if(m.color===color) steps.push({
    fen:m.before, answer:m, reply:moves[i+1], previous:moves[i-1],
  });
  lessons.set(id,{id,color,steps});
}
line('intro','w','e4 e5 Nf3 Nc6 Bc4 Bc5 O-O');
line('passant','w','exd6','4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2');
line('fork','w','Nc7+ Kd7 Nxa8','r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1');
line('alien','w','e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7 Kxf7 Nf3 c5');
line('king','w','e4 e5 f4 d5 exd5 exf4 Nf3 Nf6 Bc4 Nxd5 O-O Be7 Bxd5 Qxd5 Nc3 Qd8 d4 O-O Bxf4 Bf5 Qe2');
line('vienna','w','e4 e5 Nc3 Nf6 f4 exf4 e5 Qe7 Qe2 Ng8 Nf3');
line('stafford','b','e4 e5 Nf3 Nf6 Nxe5 Nc6 Nxc6 dxc6 d3 Bc5 Bg5 Nxe4 Bxd8 Bxf2+ Ke2 Bg4#');
line('evans','w','e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4');
line('queen','w','d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3');
line('danish','w','e4 e5 d4 exd4 c3 dxc3 Bc4 cxb2 Bxb2');

// Check each curated exercise against the same rules engine as a match.
// Use independent, colour-reversed positions for the shared UTC calendar.
const puzzles=[];
function mate(fen) {
  const game=new Chess(fen);
  const answers=game.moves({verbose:true}).filter(m=>m.san.endsWith('#'));
  if(answers.length!==1) throw Error('Expected one mate in '+fen);
  return {color:game.turn(),steps:[{fen,answer:answers[0]}]};
}
function puzzle(difficulty,fen) {
  puzzles.push({id:'mate-'+(puzzles.length+1),difficulty,...mate(fen)});
}
function after(moves) {
  const g=new Chess();
  for(const move of moves.split(' ')) g.move(move);
  return g.fen();
}
puzzle(500,'6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
puzzle(580,'7k/8/5KQ1/8/8/8/8/8 w - - 0 1');
puzzle(620,after('f3 e5 g4'));
puzzle(700,'k7/1p6/1K6/8/8/8/7R/8 w - - 0 1');
puzzle(740,after('e4 e5 Bc4 Nc6 Qh5 Nf6'));
puzzle(800,'6rk/6pp/7N/8/8/8/8/K7 w - - 0 1');
puzzle(860,'k7/ppp5/8/8/8/8/8/6QK w - - 0 1');
puzzle(940,after('e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1 Bxf7+ Ke7'));
puzzle(1030,after('e4 e5 Nf3 Nf6 Nxe5 Nc6 Nxc6 dxc6 d3 Bc5 Bg5 Nxe4 Bxd8 Bxf2+ Ke2'));
puzzle(1150,after('e4 e5 Nf3 Nc6 Bc4 d6 Nc3 Bg4 h3 Bh5 Nxe5 Bxd1 Bxf7+ Ke7'));
const calendar=puzzles.map(({steps:[{fen}]})=>{
  const [placement,side]=fen.split(' ');
  const flipped=placement.split('/').reverse().join('/').replace(/[a-z]/ig,c=>c===c.toLowerCase()?c.toUpperCase():c.toLowerCase());
  const start=flipped+' '+(side==='w'?'b':'w')+' - - 0 1';
  return mate(start);
});
for(const fen of compositions.slice(0,30)) {
  // Initial difficulty estimate, not an official puzzle rating.
  const game=new Chess(fen);
  const choices=game.moves();
  const target=choices.find(s=>s.endsWith('#'));
  puzzle(600+10*choices.length+50*choices.filter(s=>s.endsWith('+')).length+(/^[NB]/.test(target)?150:0),fen);
}
calendar.push(...compositions.slice(30,60).map(mate));
// Unrated speed round has independent diagrams. The personal best lives in this browser.
export const sprint=compositions.slice(60).map(fen=>{
  const {color,steps}=mate(fen);
  return {color,fen,legal:new Chess(fen).moves({verbose:true}).map(m=>m.lan),answer:steps[0].answer.lan};
});
function catalog() {
  const day=nowIso().slice(0,10);
  const daily={...calendar[Math.floor(Date.parse(day)/86400000)%calendar.length],id:'day-'+day};
  return [daily,...lessons.values(),...puzzles];
}
export async function school(db,uid) {
  const rows=await db.all('SELECT drill,progress,solved_at,scored,delta FROM chess_drills WHERE user_id=?',[uid]);
  const byId=new Map(rows.map(r=>[r.drill,r]));
  return catalog().map(({id,color,steps,difficulty})=>{
    const row=byId.get(id);
    return {id,color,count:steps.length,difficulty,progress:row?.progress||0,solved:!!row?.solved_at,scored:!!row?.scored,delta:row?.delta};
  });
}
export async function practice(db,uid,id,{action='open',move,version}) {
  const drill=catalog().find(d=>d.id===id);
  if(!drill || !['open','play','hint','reset'].includes(action)) throw bad('Задание недоступно.');
  const {steps,color,difficulty}=drill;
  return db.tx(async tx=>{
    await tx.run('INSERT INTO chess_drills(user_id,drill) VALUES (?,?) ON CONFLICT(user_id,drill) DO NOTHING',[uid,id]);
    const row=await tx.get('SELECT * FROM chess_drills WHERE user_id=? AND drill=?'+(db.kind==='pg'?' FOR UPDATE':''),[uid,id]);
    let correct=null;
    const step=steps[row.progress];
    if(action!=='open') {
      if(version!==row.version || (!step && action!=='reset')) throw new HttpError(409,'Позиция изменилась. Обновите партию.');
      if(action==='reset') row.progress=0;
      if(action==='hint') row.helped=1;
      if(action==='play') {
        if(!new Chess(step.fen).moves({verbose:true}).some(m=>m.lan===move)) throw bad('Недопустимый ход.');
        correct=move===step.answer.lan;
        row.attempts++;
        if(correct) row.progress++;
        if(row.progress===steps.length) row.solved_at ||= nowIso();
      }
      if(difficulty && !row.scored && (action==='hint' || action==='play')) {
        if(action==='play') row.delta=await ratePuzzle(tx,uid,difficulty,correct);
        row.scored=1;
      }
      await tx.run(`UPDATE chess_drills SET progress=?,version=version+1,attempts=?,helped=?,scored=?,delta=?,solved_at=?
        WHERE user_id=? AND drill=?`,[row.progress,row.attempts,row.helped,row.scored,row.delta,row.solved_at,uid,id]);
      row.version++;
    }
    const current=steps[row.progress], lastStep=steps[row.progress-1];
    const last=current?.previous || lastStep?.reply || lastStep?.answer;
    const fen=current?.fen || last.after;
    const game=new Chess(fen);
    return {id,color,fen,check:game.isCheck(),last:last?.lan,lastSan:last?.san,
      version:row.version,progress:row.progress,count:steps.length,complete:!current,
      correct,delta:row.delta,helped:!!row.helped,scored:!!row.scored,difficulty,
      legal:current?game.moves({verbose:true}).map(m=>m.lan):[],
      cue:current && (lessons.has(id)||action==='hint') ? current.answer.san : null,
      hint:action==='hint'?current?.answer.lan:null};
  });
}
