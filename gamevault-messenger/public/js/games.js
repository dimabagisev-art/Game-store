import { fullscreenButton, pauseInfo, regionLabel } from './adam.js';
import { h, icon, toast, modal, confirmBox } from './ui.js';
import { t } from './i18n.js';
import { on, S } from './state.js';
import * as A from './api.js';
import { board, piece } from './board.js';
import { arenaHome, delta, paceLabel } from './arena-home.js';
import { announce, attentionWatcher, soundSwitch } from './arena-live.js';
import { checkBadge } from './arena-checks.js';
import { analysisButton } from './arena-analysis.js';
import { botName, coaching } from './chess-training.js';
import { replay } from './chess-replay.js';
import { portrait } from './arena-portraits.js';
import { sfx } from './sounds.js';

const button = (text, onclick, kind = 'sec') => h('button', { class:'btn ' + kind, type:'button', onclick }, text);
const hint = text => h('div', { class:'hint', text });
const format = ms => {
  const n = Math.max(0, Math.ceil(ms/1000));
  if(n>=86400) return t('{n} дн.',{n:Math.floor(n/86400)})+' '+Math.floor((n%86400)/3600)+' '+t('ч');
  if(n>=3600) return Math.floor(n/3600)+' '+t('ч')+' '+t('{n} мин',{n:Math.floor(n%3600/60)});
  return Math.floor(n/60) + ':' + String(n%60).padStart(2,'0');
};
const reason = key => ({
  agreement:t('Ничья по соглашению'), mate:t('Мат'), stalemate:t('Пат'), time:t('Время вышло'), material:t('Недостаточно фигур для мата'),
  repeat:t('Повтор позиции'), fifty:t('Правило 50 ходов'), cancel:t('Партия отменена'),
  expired:t('Поиск завершён'), resign:t('Сдача'), limit:t('Лимит ходов'),
})[key] || '';
function score(g) {
  if (g.result === '*') return reason(g.reason);
  if (g.result === '1/2-1/2') return t('Ничья');
  return (g.result === '1-0') === (g.color === 'w') ? t('Победа') : t('Поражение');
}
const opponent = g => g.mode === 'bot' ? botName(g.bot) : '@' + (g.color === 'w' ? g.black : g.white);

function impulse(host, back) {
  const key = 'gv.impulse.' + S.me.id;
  let best = 0;
  try { best = Number(localStorage.getItem(key)) || 0; } catch {}
  let sequence = [], index = 0, accepting = false, run = 0;
  const timers = new Set();
  function later(fn, time) {
    const handle = setTimeout(() => { timers.delete(handle); if (host.isConnected) fn(); }, time);
    timers.add(handle);
  }
  const label = h('h2', { 'aria-live':'polite', text:t('Запомни порядок огней') });
  const record = hint(t('Рекорд на устройстве · {n}', { n: best }));
  const play = button(t('Начать'), () => { sequence = []; play.hidden = true; round(); }, '');
  const field = h('div', { class:'pulse-grid' });
  const pads = Array.from({length:9}, (_,i) => h('button', { class:'pulse-pad', 'aria-label':String(i+1),
    onclick:() => tap(i) }, h('span',{text:i+1})));
  field.append(...pads);
  function blink(i, duration) {
    pads[i].classList.add('lit');
    sfx.play('pop');
    later(() => pads[i].classList.remove('lit'), duration);
  }
  function round() {
    accepting = false; index = 0;
    const n = Math.floor(Math.random()*9);
    sequence.push(n === sequence.at(-1) ? (n+1)%9 : n);
    label.textContent = t('Смотри · {n}', { n:sequence.length });
    const pace = Math.max(340, 660 - sequence.length*20);
    // Schedule from each actual flash so a busy phone cannot fire the entire sequence in one tick.
    function flash(i) {
      if (i === sequence.length) {
        accepting = true;
        label.textContent = t('Повтори порядок');
        return;
      }
      if (document.hidden) { later(()=>flash(i),300); return; }
      blink(sequence[i],pace*0.65);
      later(()=>flash(i+1),pace);
    }
    later(()=>flash(0),420);
  }
  function tap(i) {
    if (!accepting) return;
    if (sequence[index] !== i) {
      accepting = false;
      label.textContent = t('Пройдено раундов · {n}', { n:sequence.length-1 });
      pads[sequence[index]].classList.add('correct');
      later(() => pads.forEach(p=>p.classList.remove('correct')), 850);
      play.hidden = false; play.textContent = t('Ещё раз');
      return;
    }
    blink(i, 160);
    if (++index === sequence.length) {
      accepting = false;
      run = sequence.length;
      best = Math.max(best,run);
      try { localStorage.setItem(key, String(best)); } catch {}
      record.textContent = t('Рекорд на устройстве · {n}', { n:best });
      label.textContent = t('Верно!');
      later(round, 750);
    }
  }
  host.append(h('div', {class:'pulse-space'}, h('div',{class:'arc-kicker',text:t('Импульс')}), label,
    field, record, play), button(t('К играм'), back));
  return () => timers.forEach(clearTimeout);
}

export function openGames(entry,invite) {
  if (document.querySelector('.games-window')) return;
  let stop = () => {}, generation = 0;
  const host = h('div', { class:'arc-host' });
  const win = modal({ title:t('Игры'), wide:true, body:host, onClose:() => { ++generation; stop(); } });
  win.el.classList.add('games-window');
  function arena(active) {
    const label=active?'Checkmate Arena':t('Игры');
    win.el.classList.toggle('arena-window',active);
    win.el.querySelector('.modal-h h2').textContent=label;
    win.el.setAttribute('aria-label',label);
  }
  function screen() {
    stop(); stop = () => {};
    const n = ++generation;
    win.body.scrollTop = 0;
    host.replaceChildren();
    return () => n === generation && host.isConnected;
  }
  function loading() {
    const current = screen();
    host.append(h('div', {class:'spinner'}));
    return current;
  }
  function failed(e) {
    screen();
    host.append(h('div',{role:'alert', class:'notice', text:e.message}), button(t('Повторить'), hall));
  }
  async function hall() {
    arena(false);
    const current = loading();
    try {
      const data = await A.get('/games');
      if (!current()) return;
      const card = (cls, name, description, art, go) => h('button', { class:'arc-card ' + cls, onclick:go },
        h('span',{class:'arc-art','aria-hidden':'true'}, art), h('span',{class:'arc-title',text:name}),
        h('span',{class:'arc-desc',text:description}), h('span',{class:'arc-go'}, icon('fwd')));
      const soon = (glyph, name) => h('div',{class:'arc-soon'}, icon(glyph), h('b',{text:name}), hint(t('В разработке')));
      const hero = card('chess-art', t('Шахматы'), data.current ? t('Продолжить партию') : t('Один на один или с ботом'),
        [piece('k'),piece('N')], () => data.current ? showMatch(data.current) : options(data));
      const pulse = card('pulse-art',t('Импульс'),t('Повтори огни по памяти'),
        h('span',{class:'pulse-art-grid'},Array.from({length:9},()=>h('i'))), () => { screen(); stop = impulse(host,hall); });
      host.replaceChildren(h('div',{class:'arc-grid'},hero,pulse), h('div',{class:'arc-ups'},
        soon('layers',t('Шашки')), soon('anchor', t('Морской бой'))));
      if (data.recent.length) host.append(h('h3',{text:t('Последние партии')}),
        h('div',{class:'arc-recent'},data.recent.map(g=>h('button',{onclick:()=>resume(g.id)},
          h('span',{text:opponent(g)}), hint(g.result), h('b',{text:score(g)})))));
    } catch(e) { if (current()) failed(e); }
  }
  async function resume(id) {
    const current = loading();
    try { const g = await A.get('/games/'+id); if (current()) showMatch(g); }
    catch (e) { if (current()) failed(e); }
  }
  async function home(section='play') {
    arena(true);
    const current=loading();
    try {
      const data=await A.get('/games');
      if(current()) options(data,section);
    } catch(e) { if(current()) failed(e); }
  }
  function options(data,section='play') {
    arena(true);
    const current=screen();
    arenaHome(host,data,{current,showMatch,resume,home,opponent,score,section,invite});
    invite=null;
    const refresh=on('chess',e=>{
      if(current() && (data.current?.id===e.detail.id || data.daily.some(g=>g.id===e.detail.id)) &&
        host.querySelector('[data-page="play"][aria-pressed="true"]')) home();
    });
    stop=refresh;
  }
  function showMatch(initial) {
    arena(true);
    const current = screen();
    let game = initial, offset = 0, busy = false, timer, polling, syncing = false, refreshDue = false;
    const clocks = {}, note = hint(''), timeLeft = hint('');
    const alive = () => game.state !== 'finished' && current();
    const path = '/games/' + game.id;
    const full=fullscreenButton(()=>game,win.el);
    const pauseClock=h('span');
    win.el.querySelector('.modal-h').insertBefore(full.btn,win.el.querySelector('.modal-h button'));
    const watch=attentionWatcher(()=>game);
    let botWake;
    function wake() {
      clearTimeout(botWake);
      if(game.botDue && alive()) botWake=setTimeout(sync,Math.max(100,Date.parse(game.botDue)-game.now+60));
      watch.update();
    }
    async function sync() {
      if (!alive()) return;
      if (busy || syncing) { refreshDue = true; return; }
      syncing = true;
      try {
        const update = await A.get(path);
        if (current() && update.version >= game.version) accept(update);
      } catch(e) {
        if (current()) {
          note.textContent = t('Нет соединения с сервером.');
          if (e.status === 404 || e.status === 401) failed(e);
        }
      } finally { syncing = false; if (refreshDue && !busy) { refreshDue = false; sync(); } }
    }
    function accept(g) {
      note.textContent = '';
      offset = g.now - Date.now();
      const changed = g.version !== game.version || !!game.pause!==!!g.pause;
      if(changed) announce(game,g);
      game = g;
      wake();
      if (!alive()) { clearInterval(timer); clearInterval(polling); }
      if (changed) draw();
      tick();
    }
    async function act(action, move) {
      if (busy || !alive() || game.pause) return;
      busy = true;
      try {
        const g = await A.post(path + '/' + action, { move, version: game.version });
        if (current() && g.version >= game.version) accept(g);
      } catch (e) {
        if (current()) { toast(e.message, { error:true }); refreshDue = true; }
      } finally {
        busy = false;
        if (refreshDue) { refreshDue = false; sync(); }
      }
    }
    function choose(moves) {
      if (busy) return;
      if (moves.length === 1) return act('move',moves[0]);
      const names = { q:t('Ферзь'),r:t('Ладья'),b:t('Слон'),n:t('Конь') };
      const m = modal({ title:t('Превращение пешки'), body:h('div',{class:'promote-row'}, moves.map(move=>{
        const letter = move.at(-1);
        return h('button',{'aria-label':names[letter],onclick:()=>{ m.close(); act('move',move); }},
          piece(game.color === 'w' ? letter.toUpperCase() : letter), names[letter]);
      })) });
    }
    function report() {
      const choices = [['assistance',t('Подсказки со стороны')],['stalling',t('Затягивание партии')],['other',t('Другое')]];
      const sel = h('select',{'aria-label':t('Причина')},choices.map(([value,text])=>h('option',{value,text})));
      modal({ title:t('Пожаловаться'),body:h('div',{class:'stack'},sel,hint(t('Модератор увидит ходы и время партии.'))),
        actions:[{label:t('Отмена'),kind:'sec'},{label:t('Отправить'),onClick:async()=>{
          try { await A.post(path + '/report', {reason:sel.value}); toast(t('Жалоба отправлена')); }
          catch(e) { toast(e.message,{error:true}); return false; }
        }}] });
    }
    let expiredCheck = 0;
    function tick() {
      if (!alive()) return;
      const now=Date.now()+offset;
      const delay=game.pause?Math.max(0,Date.parse(game.pause.until)-now):0;
      if(game.pause){
        pauseClock.textContent=format(delay);
        if(!delay && Date.now()>expiredCheck){expiredCheck=Date.now()+1500;sync();}
      }
      const remaining = Date.parse(game.deadline) - now - delay;
      timeLeft.textContent = format(remaining);
      const c = game.fen.split(' ')[1];
      if (clocks[c]) { clocks[c].textContent = format(remaining); clocks[c].classList.toggle('urgent', remaining <= 30000); }
      if (remaining <= 0 && Date.now() > expiredCheck) { expiredCheck = Date.now() + 3000; sync(); }
    }
    function draw() {
      if (game.state === 'waiting') {
        const room = game.room;
        host.replaceChildren(h('div',{class:'arc-options stack'}, h('div',{class:'chess-badge'},piece('N')),
          h('h2',{text:room ? t('Комната для друга') : t('Ищем соперника…')}),
          room ? [hint(t('Отправь этот код другу')),h('strong',{class:'share-code',text:room}),
            button(t('Пригласить по ссылке'),async()=>{
              const url=location.origin+'/#/chess/'+room;
              try {
                if(navigator.share) await navigator.share({title:'Checkmate Arena',url});
                else {await navigator.clipboard.writeText(url);toast(t('Скопировано'));}
              } catch(e){if(e.name!=='AbortError') toast(url);}
            },''),
            button(t('Копировать код'), async()=>{
              try { await navigator.clipboard.writeText(room); toast(t('Скопировано')); }
              catch { toast(t('Выдели код и скопируй его вручную.')); }
            })] : h('div',{class:'spinner'}),
          hint(paceLabel(game.pace)+(game.rated?' · Elo':'')), timeLeft, hint(t('Поиск продолжится, если закрыть окно.')), button(t('Отмена'),()=>act('cancel'))),note);
        return;
      }
      const done = game.state === 'finished', myTurn = game.legal.length > 0;
      const label = game.pause ? t('Проверка партии') : done ? score(game) : game.botDue ? t('{name} обдумывает ход…',{name:opponent(game)}) : myTurn ? t('Твой ход') : t('Ход соперника');
      const player = color => {
        const name = color === game.color ? t('Вы') : opponent(game)+(game.region?' · '+regionLabel(game.region):'');
        clocks[color] = h('b',{class:'arc-clock',text:format(game.clocks[color])});
        return h('div',{class:'chess-player'},game.bot && color!==game.color ? portrait(game.bot) : piece(color==='w'?'K':'k'),h('span',{text:name}),done ? null : clocks[color]);
      };
      const status = done && game.result !== '*' ? game.result + ' · ' + reason(game.reason)
        : !done && game.check ? t('Шах') : '';
      const history = done && game.replay?.length ? replay(game.replay,game.color) : null;
      const details = h('div',{class:'match-details'},
        h('div',{class:'match-head',role:'status'}, h('h2',{text:label}),h('b',{text:status})),
        h('div',{class:'row sp'},hint(paceLabel(game.pace)+(game.rated?' · Elo':'')+
          (game.rating?' '+game.rating.before+' → '+(game.rating.before+game.rating.change)+(game.rating.provisional?'?':'')+' ('+delta(game.rating.change)+')':'')),soundSwitch()),
        game.pause?pauseInfo(game,pauseClock):null,
        game.botDue?h('div',{class:'thinking'},h('i'),h('i'),h('i')):null,
        history?.controls,
        done?checkBadge(game):null,
        history && game.result!=='*' ? analysisButton(game):null,
        game.coach && !game.botDue && (!done || game.alternative) ? coaching(game,act) : null,
        h('div',{class:'move-strip'}, game.moves.map((m,i)=>h('span',{text:i%2 ? m : (i/2+1)+'. '+m}))),
        !done && !game.pause ? hint(t('При выходе время продолжает идти.')) : null, note,
        !done && game.drawBy===S.me.id?hint(t('Ничья предложена')):null,
        h('div',{class:'match-actions'},button(t('Шахматы'),()=>home(),done ? '' : 'sec'),
          button(t('К играм'),hall),
          !done && !game.pause && game.black && game.moves.length>=2 && game.drawBy!==S.me.id && (game.drawBy || myTurn)
            ? button(game.drawBy?t('Принять ничью'):t('Предложить ничью'),()=>act('draw')) : null,
          !done && !game.pause ? button(t('Сдаться'), async()=>{
            if (await confirmBox(t('Сдаться?'),t('Партия закончится поражением.'),{ok:t('Сдаться'),danger:true})) act('resign');
          }) : null, game.black ? button(t('Пожаловаться'), report) : null));
      host.replaceChildren(h('div',{class:'match-grid'},h('div',{class:'board-wrap'},
        player(game.color==='w'?'b':'w'), history?.preview || board(game, myTurn ? choose : null), player(game.color)),details));
      const strip = details.querySelector('.move-strip');
      strip.scrollTop = strip.scrollHeight;
      strip.scrollLeft = strip.scrollWidth;
    }
    offset = initial.now - Date.now();
    draw(); tick(); wake();
    const unsubscribe = on('chess', e => { if (e.detail.id === game.id && e.detail.version > game.version) sync(); });
    const visible = () => { if (!document.hidden) sync(); };
    document.addEventListener('visibilitychange', visible);
    if (alive()) {
      timer = setInterval(tick,300);
      polling = setInterval(visible, 6000);
    }
    stop = () => { full.stop(); watch.stop(); clearTimeout(botWake); clearInterval(timer); clearInterval(polling); unsubscribe(); document.removeEventListener('visibilitychange',visible); };
    if (alive()) sync();
  }
  if(entry==='chess') home(); else hall();
}
