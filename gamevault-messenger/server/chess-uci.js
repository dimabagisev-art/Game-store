import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { HttpError } from './util.js';

const busy = () => new HttpError(503, 'Анализ временно недоступен. Повторите позже.');
const engine = createRequire(import.meta.url).resolve('stockfish');
const preload = fileURLToPath(new URL('./engine-local.cjs',import.meta.url));

// The public review and the private fair-play worker share one CPU slot.
// Each job gets a separate process, with no account data or inherited secrets.
let tail=Promise.resolve();
export function withEngine(run) {
  const job=tail.then(()=>session(run));
  tail=job.catch(()=>{});
  return job;
}
async function session(run) {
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
    return await run(text=>proc.stdin.write(text),read);
  } finally { clearTimeout(timer); output.close(); kill(); }
}
