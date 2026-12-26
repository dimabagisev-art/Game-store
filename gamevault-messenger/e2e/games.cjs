// Local only. Run with Playwright and Chromium installed: node e2e/games.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');

(async()=>{
  const { startServer, Client } = await import('../test/helpers.js');
  const server = await startServer();
  const browser = await chromium.launch();
  const errors = [];
  let page;
  const shot = async name=>{
    if(!process.env.SHOTS) return;
    fs.mkdirSync(process.env.SHOTS,{recursive:true});
    await page.screenshot({animations:'disabled',path:process.env.SHOTS+'/'+name+'.png'});
  };
  const mobile={width:360,height:780}, desktop={width:1200,height:830};
  const login = async (owner=false)=>{
    const ctx=await browser.newContext({locale:'ru-RU',viewport:owner?desktop:mobile});
    page=await ctx.newPage();
    page.setDefaultTimeout(6800);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(server.origin);
    await page.fill('[name=login]',owner?'admin@example.com':'luna');
    await page.fill('[name=password]',owner?'AdminPass-12345':'Correct-Horse-9');
    await page.click('button[type=submit]');
    await page.waitForSelector('.games-tab');
  };
  const button=async name=>page.getByRole('button',{name,exact:true}).last().click();
  const fit=async selector=>{
    const dims=await page.locator(selector).evaluate(e=>[e.clientWidth,e.scrollWidth]);
    assert.ok(dims[1]<=dims[0]+2,selector+' overflows '+dims.join('/'));
  };
  try {
    const a=new Client(server), b=new Client(server);
    assert.equal((await a.register('luna')).status,201);
    assert.equal((await b.register('solis')).status,201);
    await login();
    const move=async (from,to)=>{
      await page.click('[data-sq='+from+']');
      await page.click('.target[data-sq='+to+']');
    };
    await page.click('.chess-tab');
    await page.waitForSelector('.arena-nav');
    await fit('.games-window .modal-b');
    await shot('home-mobile');
    await button('Не играл');
    await page.waitForSelector('[data-drill=alien]');
    await fit('.games-window .modal-b');
    await shot('school-mobile');
    await page.click('[data-drill=alien]');
    await move('e2','e4');
    await page.waitForSelector('.study-cue:has-text("d4")');
    await shot('alien');
    await button('К заданиям');
    await page.waitForSelector('[data-drill=alien]:has-text("1/7")');
    await page.click('[data-page=puzzle]');
    await button('Спринт · 60 секунд без рейтинга');
    await page.waitForSelector('.sprint-board .chess-board');
    await fit('.games-window .modal-b');
    await button('К заданиям');
    await page.click('[data-drill=mate-1]');
    await move('a1','a8');
    await page.waitForSelector('.study-board:has-text("Верно!")');
    await page.click('[data-page=history]');
    await page.waitForSelector('.arena-ratings.detailed');
    await fit('.games-window .modal-b');
    await page.setViewportSize(desktop);
    await page.click('[data-page=play]');
    await page.click('.pace-details summary');
    assert.equal(await page.locator('[data-pace]').count(),12);
    await shot('pace');
    await page.click('[data-pace="3+2"]');
    await shot('home-desktop');
    await page.setViewportSize(mobile);
    await button('Найти соперника');
    await page.waitForSelector('.arc-options');
    let match=(await b.post('/games/start',{mode:'quick',rated:true,pace:'3+2'})).data;
    await page.waitForSelector('.chess-board');
    await page.click('.adam-expand');
    await page.waitForSelector('.arena-full');
    const exited=page.waitForResponse(r=>r.url().endsWith('/attention') && r.request().postDataJSON().kind==='fullscreen');
    await page.click('.adam-expand');
    assert.ok((await exited).ok());
    const exit=await server.db.get('SELECT fullscreen_exit FROM chess_attention WHERE game_id=?',[match.id]);
    assert.equal(exit.fullscreen_exit,1);
    const attention=page.waitForResponse(r=>r.url().endsWith('/attention'));
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.ok((await attention).ok());
    const signal=await server.app.locals.ctx.db.get("SELECT kind FROM chess_attention WHERE game_id=?",[match.id]);
    assert.equal(signal.kind,'hidden');
    await page.evaluate(()=>{
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const path='/games/'+match.id;
    for(const [from,to,answer] of [['f2','f3','e7e5'],['g2','g4','d8h4']]) {
      await move(from,to);
      await page.waitForSelector('.match-head:has-text("Ход соперника")');
      match=(await b.post(path+'/move',{move:answer,version:match.version+1})).data;
      await page.waitForSelector(answer==='e7e5'?'.move-strip:has-text("e5")':'.match-head:has-text("Поражение")');
    }
    await page.waitForSelector('.check-receipt[data-check="pending"]');
    const worker=server.app.locals.ctx.fair;
    assert.equal(await worker.take(),true);
    await page.waitForSelector('.check-receipt[data-check="short"]');
    await fit('.games-window .modal-b');
    await shot('check-complete');
    await button('Разбор партии');
    await page.waitForSelector('.arena-analysis .move-mark');
    assert.equal(await page.locator('.evaluation-graph button').count(),4);
    await fit('.analysis-window .modal-b');
    await shot('analysis-mobile');
    await page.locator('.arena-analysis select').selectOption('2');
    await button('Переиграть ход');
    await page.waitForSelector('.arena-analysis:has-text("Найди лучший ход")');
    await button('К разбору');
    await page.locator('.arena-analysis select').selectOption('3');
    assert.equal(await page.locator('.move-mark').textContent(),'#');
    await page.keyboard.press('Escape');
    await button('Шахматы');
    await page.waitForSelector('.arena-ratings:has-text("Блиц")');
    await page.click('[data-page=history]');
    await page.waitForSelector('.arena-list .check-receipt[data-check="short"]');
    await fit('.games-window .modal-b');
    await shot('check-history');
    await page.keyboard.press('Escape');
    console.log('OK вкладка, урок, задача, рейтинговый блиц, видимость, разбор и повтор позиции');
    await page.click('.games-tab');
    await page.waitForSelector('.pulse-art');
    assert.equal(await page.locator('.arc-soon').count(),2);
    await fit('.games-window .modal-b');
    await shot('games');
    await page.click('.pulse-art');
    // Arm before starting: the first flash may be shorter than a Playwright polling interval.
    await page.locator('.pulse-grid').evaluate(grid=>{
      const observer=new MutationObserver(()=>{
        const lit=grid.querySelector('.lit');
        if(lit) { grid.dataset.seen = lit.getAttribute('aria-label'); observer.disconnect(); }
      });
      observer.observe(grid,{attributes:true,attributeFilter:['class'],subtree:true});
    });
    await button('Начать');
    const step=Number(await page.locator('.pulse-grid[data-seen]').getAttribute('data-seen'));
    await page.waitForSelector('.pulse-space h2:has-text("Повтори")');
    await page.locator('.pulse-pad').nth(step-1).click();
    await page.waitForSelector('.pulse-space .hint:has-text("1")');
    await button('К играм');
    console.log('OK Импульс, рекорд и каталог на телефоне');
    await page.click('.chess-art');
    await button('Сыграть с тренером');
    await page.waitForSelector('.training-setup');
    await fit('.modal:has(.training-setup) .modal-b');
    await shot('trainer');
    await page.click('[data-id="fox"]');
    await page.click('[data-id="mira"]');
    await button('Играть');
    await page.waitForSelector('.coach-panel');
    await button('Намёк');
    await button('Показать ход');
    await page.waitForSelector('.coach-square');
    assert.equal(await page.locator('.coach-square').count(),2);
    await fit('.games-window .modal-b');
    await shot('board');
    await move('e2','e4');
    await page.waitForSelector('.thinking');
    await page.waitForSelector('.move-strip span:only-child');
    await button('Эхо хода');
    await page.waitForSelector('.coach-panel:has-text("Попробуй другой ход")');
    await move('d2','d4');
    await button('Сравнить');
    await page.waitForSelector('.echo-compare');
    assert.equal(await page.locator('.echo-compare .chess-cell').count(),128);
    await page.keyboard.press('Escape');
    await button('Сдаться');
    await page.click('.modal-f button.danger');
    await page.waitForSelector('.match-head:has-text("Поражение")');
    await button('Назад');
    await page.waitForSelector('.replay-controls:has-text("1/2")');
    await button('К играм');
    console.log('OK тренер, двухэтапная помощь, Эхо хода и завершение');
    await page.click('.chess-art');
    await button('Создать комнату');
    const code=await page.locator('.share-code').innerText();
    const game=(await b.post('/games/start',{mode:'join',code})).data;
    await page.waitForSelector('.chess-board');
    assert.equal(await page.locator('.coach-panel').count(),0);
    await move('e2','e4');
    await page.waitForSelector('.match-head:has-text("Ход соперника")');
    assert.equal((await b.post('/games/'+game.id+'/move',{move:'e7e5',version:game.version+1})).status,200);
    await page.waitForSelector('.move-strip:has-text("e5")');
    await button('Пожаловаться');
    await page.click('.modal-f button:has-text("Отправить")');
    await page.waitForSelector('.toast:has-text("Жалоба отправлена")');
    console.log('OK комната, онлайн-ходы, отправка жалобы');
    // Build a finished match outside the private room. Analyse it with the
    // real background worker, before any user requests a game review.
    const sky=new Client(server),nova=new Client(server);
    await sky.register('skylark');
    await nova.register('novastar');
    const rated=client=>client.post('/games/start',{mode:'quick',rated:true,pace:'10+0'});
    await rated(sky);
    let sample=(await rated(nova)).data;
    const moves='e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6b8 d2d4 b8d7 b1d2 c8b7 b3c2 f8e8'.split(' ');
    for(const [i,lan] of moves.entries()) {
      sample=(await (i%2?nova:sky).post('/games/'+sample.id+'/move',{move:lan,version:sample.version})).data;
    }
    assert.equal((await sky.post('/games/'+sample.id+'/resign',{version:sample.version})).status,200);
    // A moderator who played must see a receipt, but never their own case in the action queue.
    const owner=new Client(server);
    await owner.login('admin@example.com','AdminPass-12345');
    await rated(owner);
    let own=(await rated(nova)).data;
    for(const [i,lan] of moves.slice(0,18).entries())
      own=(await (i%2?nova:owner).post('/games/'+own.id+'/move',{move:lan,version:own.version})).data;
    await server.db.run(`INSERT INTO chess_cases(game_id,player_id,created_at,signal)
      SELECT id,white_id,updated_at,'focus' FROM chess_games WHERE id=?
      UNION ALL SELECT id,black_id,updated_at,'focus' FROM chess_games WHERE id=?`,[own.id,own.id]);
    assert.equal((await owner.post('/games/'+own.id+'/resign',{version:own.version})).status,200);
    for(let i=0;i<6 && await worker.take();i++) { /* drain coalesced jobs */ }
    await login(true);
    await page.click('.sb-head .icon-btn[title="Меню"]');
    await page.click('.menu button:has-text("Админ-панель")');
    const nav=page.locator('.admin-nav button');
    await nav.first().waitFor();
    const sections=await nav.evaluateAll(items=>items.map(b=>b.dataset.key));
    assert.equal(sections.length,21);
    for(const viewport of [desktop,mobile]){
      await page.setViewportSize(viewport);
      for(const key of sections){
        if(viewport===desktop) await page.click('.admin-nav [data-key='+key+']');
        else await page.selectOption('.admin-select',key);
        await page.waitForSelector('.admin-pane[aria-busy="false"] [data-section='+key+']');
        const content=page.locator('.admin-view');
        const title=(await content.innerText()).trim();
        assert.ok(title.length && !title.includes('Не удалось загрузить раздел'),key+' '+title.slice(0,120));
        await fit('.admin-shell');
        await fit('.admin-pane');
        if(['dash','games','users'].includes(key)) await shot(key+'-'+viewport.width);
        if(key==='games'){
          await page.click('.own-checks summary:has-text("Мои партии")');
          await page.waitForSelector('.own-receipt:has-text("Вкладка часто скрывалась × 2")');
          assert.equal(await page.locator('.own-receipt button').count(),0);
          assert.equal(await page.locator('.case-row').count(),1);
          await fit('.admin-pane');
          await fit('.own-checks');
          await shot('check-mine-'+viewport.width);
          await page.click('.own-info summary');
          await page.waitForSelector('.own-info .hint:has-text("другой модератор")');
          await page.click('.own-checks > summary');
          await page.click('.case-row');
          await page.waitForSelector('.review-position');
          await button('Назад');
          await page.waitForSelector('.review-game:has-text("1/2")');
          await fit('.modal:has(.review-game) .modal-b');
          await page.keyboard.press('Escape');
          await page.selectOption('.fp-filters select','reports');
          await page.fill('.fp-filters input','skylark');
          await page.press('.fp-filters input','Enter');
          await page.click('.case-row:has-text("@skylark")');
          await page.waitForSelector('.fair-panel:has-text("Stockfish")');
          await fit('.fp-window .modal-b');
          await shot('fair-report-'+viewport.width);
          if(viewport===desktop) {
            await button('Проверить глубже');
            await page.waitForSelector('.toast:has-text("Анализ в очереди")');
            assert.equal(await worker.take(),true);
            await button('Обновить отчёт');
            await page.waitForSelector('.fair-panel:has-text("Углублённая проверка")');
          }
          await page.keyboard.press('Escape');
        }
        if(key==='errors'){
          const input=page.locator('.code-search input');
          await input.fill('ice_connection_failed');
          assert.equal(await page.locator('.code-row').count(),1);
          await input.fill('409');
          assert.equal(await page.locator('.code-row').count(),2);
        }
      }
      console.log('OK',sections.length,'разделов администратора',viewport.width);
    }
    const confirmDecision = async label=>{
      await button(label);
      await page.fill('.modal input[type=password]','AdminPass-12345');
      await page.fill('.modal input[aria-label="Причина"]','Проверка тестовой партии');
      await button('Подтвердить');
      await page.waitForSelector('.review-game',{state:'detached'});
    };
    await page.selectOption('.admin-select','games');
    await page.click('.case-row');
    await confirmDecision('Ограничить на 24 часа');
    await page.waitForSelector('.case-list .empty');
    assert.ok((await b.get('/games')).data.until);
    await page.selectOption('.admin-view select','1');
    await page.click('.case-row');
    await confirmDecision('Снять ограничение');
    assert.equal((await b.get('/games')).data.until,null);
    console.log('OK ограничение в шахматах и отмена через архив');
    await page.selectOption('.admin-select','users');
    await page.click('.admin-view tr.click:has-text("@solis")');
    await button('Удалить аккаунт');
    await page.fill('.modal input[type=password]','AdminPass-12345');
    await page.fill('.modal input[aria-label="Причина"]','Тест удаления');
    await page.click('.modal-f .btn.danger');
    await page.waitForSelector('.admin-view tr.click:has-text("@solis")',{state:'detached'});
    assert.equal(await page.locator('.modal[aria-label="Профиль пользователя"]').count(),0);
    console.log('OK удаление тестового профиля и обновление списка');
    assert.deepEqual(errors,[]);
  }catch(e){
    if(page) {
      await shot('games-error');
      console.error(errors,await page.locator('.modal:visible').last().innerText({timeout:600}).then(s=>s.slice(0,260)).catch(()=>''));
    }
    throw e;
  }finally{
    await browser.close();
    await server.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
