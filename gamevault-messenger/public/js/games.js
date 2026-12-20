import { h, icon, toast, modal, confirmBox } from './ui.js';
import { t } from './i18n.js';
import { on, S } from './state.js';
import * as A from './api.js';
import { board, piece } from './board.js';
import { botName, trainingSetup, coaching } from './chess-training.js';
import { replay } from './chess-replay.js';
import { portrait } from './arena-portraits.js';
import { sfx } from './sounds.js';

const button = (text, onclick, kind = 'sec') => h('button', { class:'btn ' + kind, type:'button', onclick }, text);
const hint = text => h('div', { class:'hint', text });
const format = ms => {
  const n = Math.max(0, Math.ceil(ms/1000));
  return Math.floor(n/60) + ':' + String(n%60).padStart(2,'0');
};
const reason = key => ({
  mate:t('Мат'), stalemate:t('Пат'), time:t('Время вышло'), material:t('Недостаточно фигур для мата'),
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

export function openGames() {
  if (document.querySelector('.games-window')) return;
  let stop = () => {}, generation = 0;
  const host = h('div', { class:'arc-host' });
  const win = modal({ title:t('Игры'), wide:true, body:host, onClose:() => { ++generation; stop(); } });
  win.el.classList.add('games-window');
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
  function options(data) {
    const current = screen();
    let pending = false;
    async function start(mode, selection = {}) {
      if (pending || !current()) return false;
      pending = true;
      controls.setAttribute('aria-busy', 'true');
      try {
        const game = await A.post('/games/start', { mode, code:input.value.trim(), ...selection });
        if (current()) showMatch(game);
      } catch(e) {
        if (!current()) return;
        toast(e.message, { error:true });
        if (e.status === 409) hall();
        else return false;
      } finally { pending = false; controls.removeAttribute('aria-busy'); }
    }
    const input = h('input',{class:'room-code',placeholder:t('Код комнаты'), 'aria-label':t('Код комнаты'),
      maxlength:10, autocomplete:'off', onkeydown:e=>{ if (e.key === 'Enter') start('join'); }});
    const controls = h('div',{class:'stack arc-options'}, h('div',{class:'chess-badge'},piece('N')),
      h('h2',{text:t('Шахматы')}), hint(t('10 минут на сторону · без рейтинга')),
      button(t('Сыграть с ботом'),()=>trainingSetup(start,false),''),
      h('button',{class:'btn sec train-choice',onclick:()=>trainingSetup(start,true)},portrait('takt'), t('Сыграть с тренером')),
      data.until ? h('div',{class:'notice',text:t('Сетевые партии недоступны до {date}',{date:new Date(data.until).toLocaleString()})})
        : [button(t('Найти соперника'),()=>start('quick')),button(t('Создать комнату'),()=>start('room')),
          h('div',{class:'row'}, input, button(t('Войти'),()=>start('join')))],
      hint(t('Ходы и время проверяет сервер. Подозрительные партии может посмотреть модератор.')),
      button(t('К играм'), hall));
    host.append(controls);
  }
  function showMatch(initial) {
    const current = screen();
    let game = initial, offset = 0, busy = false, timer, polling, syncing = false, refreshDue = false;
    const clocks = {}, note = hint(''), timeLeft = hint('');
    const alive = () => game.state !== 'finished' && current();
    const path = '/games/' + game.id;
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
      const changed = g.version !== game.version;
      game = g;
      if (!alive()) { clearInterval(timer); clearInterval(polling); }
      if (changed) { draw(); if (g.state === 'active' && g.last) sfx.play('pop'); }
      tick();
    }
    async function act(action, move) {
      if (busy || !alive()) return;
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
      const remaining = Date.parse(game.deadline) - Date.now() - offset;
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
            button(t('Копировать код'), async()=>{
              try { await navigator.clipboard.writeText(room); toast(t('Скопировано')); }
              catch { toast(t('Выдели код и скопируй его вручную.')); }
            })] : h('div',{class:'spinner'}),
          timeLeft, hint(t('Поиск продолжится, если закрыть окно.')), button(t('Отмена'),()=>act('cancel'))),note);
        return;
      }
      const done = game.state === 'finished', myTurn = game.legal.length > 0;
      const label = done ? score(game) : myTurn ? t('Твой ход') : t('Ход соперника');
      const player = color => {
        const name = color === game.color ? t('Вы') : opponent(game);
        clocks[color] = h('b',{class:'arc-clock',text:format(game.clocks[color])});
        return h('div',{class:'chess-player'},game.bot && color!==game.color ? portrait(game.bot) : piece(color==='w'?'K':'k'),h('span',{text:name}),done ? null : clocks[color]);
      };
      const status = done && game.result !== '*' ? game.result + ' · ' + reason(game.reason)
        : !done && game.check ? t('Шах') : '';
      const history = done && game.replay?.length ? replay(game.replay,game.color) : null;
      const details = h('div',{class:'match-details'},
        h('div',{class:'match-head',role:'status'}, h('h2',{text:label}),h('b',{text:status})),
        history?.controls,
        game.coach && (!done || game.alternative) ? coaching(game,act) : null,
        h('div',{class:'move-strip'}, game.moves.map((m,i)=>h('span',{text:i%2 ? m : (i/2+1)+'. '+m}))),
        !done ? hint(t('При выходе время продолжает идти.')) : null, note,
        h('div',{class:'match-actions'},button(t('К играм'),hall,done ? '' : 'sec'),
          !done ? button(t('Сдаться'), async()=>{
            if (await confirmBox(t('Сдаться?'),t('Партия закончится поражением.'),{ok:t('Сдаться'),danger:true})) act('resign');
          }) : null, game.black ? button(t('Пожаловаться'), report) : null));
      host.replaceChildren(h('div',{class:'match-grid'},h('div',{class:'board-wrap'},
        player(game.color==='w'?'b':'w'), history?.preview || board(game, myTurn ? choose : null), player(game.color)),details));
      const strip = details.querySelector('.move-strip');
      strip.scrollTop = strip.scrollHeight;
      strip.scrollLeft = strip.scrollWidth;
    }
    offset = initial.now - Date.now();
    draw(); tick();
    const unsubscribe = on('chess', e => { if (e.detail.id === game.id && e.detail.version > game.version) sync(); });
    const visible = () => { if (!document.hidden) sync(); };
    document.addEventListener('visibilitychange', visible);
    if (alive()) {
      timer = setInterval(tick,300);
      polling = setInterval(visible, 6000);
    }
    stop = () => { clearInterval(timer); clearInterval(polling); unsubscribe(); document.removeEventListener('visibilitychange',visible); };
    if (alive()) sync();
  }
  hall();
}
