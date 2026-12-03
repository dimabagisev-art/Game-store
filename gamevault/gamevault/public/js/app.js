import { api } from './api.js';
import { state } from './state.js';
import { route, startRouter } from './router.js';
import { initHeader, renderFooter, onRouteChange } from './layout.js';
import { homePage } from './pages/home.js';
import { catalogPage } from './pages/catalog.js';
import { gamePage } from './pages/game.js';
import { newsListPage, newsArticlePage } from './pages/news.js';
import { loginPage, registerPage, registerPublisherPage } from './pages/auth.js';
import { accountPage } from './pages/account.js';
import { publisherDashboardPage, newsEditorPage } from './pages/publisher.js';
import { adminPage, gameEditorPage } from './pages/admin.js';

async function boot() {
  const [cfg, me] = await Promise.allSettled([api('GET', '/config'), api('GET', '/auth/me')]);
  if (cfg.status === 'fulfilled') state.config = cfg.value;
  state.user = me.status === 'fulfilled' ? me.value.user : null;

  initHeader(document.getElementById('site-header'));
  renderFooter(document.getElementById('site-footer'));

  route('/', homePage);
  route('/games', catalogPage);
  route('/games/:slug', gamePage);
  route('/news', newsListPage);
  route('/news/:slug', newsArticlePage);
  route('/login', loginPage);
  route('/register', registerPage);
  route('/register/publisher', registerPublisherPage);
  route('/account', accountPage);
  route('/publisher', publisherDashboardPage);
  route('/publisher/news/:id', newsEditorPage);
  route('/admin', adminPage);
  route('/admin/games/:id', gameEditorPage);

  await startRouter({ main: document.getElementById('main'), onRender: onRouteChange });
}

boot().catch((e) => {
  console.error(e);
  const main = document.getElementById('main');
  if (main) main.textContent = 'Не удалось запустить приложение. Обновите страницу.';
});

