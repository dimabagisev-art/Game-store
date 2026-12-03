import fs from 'node:fs';
import path from 'node:path';
import { escapeHtml } from './util.js';
import { NEWS_FROM, NEWS_VISIBLE, artCover } from './routes/public.js';

/**
 * Подставляет в index.html заголовок/описание/Open Graph для страниц игр и новостей,
 * чтобы поисковики и мессенджеры показывали нормальные превью (сам сайт — SPA).
 * Также отдаёт robots.txt и sitemap.xml.
 */
export function seoRoutes({ app, db, cfg, publicDir }) {
  const template = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const DEFAULT = {
    title: `${cfg.siteName} — каталог игр для ПК и игровые новости`,
    description:
      'Каталог игр для ПК: обложки и скриншоты, системные требования, отзывы и рейтинги, метки проверки и ссылки на легальные магазины. Свежие игровые новости от проверенных изданий.',
  };

  const baseUrl = (req) => cfg.siteUrl || `${req.protocol}://${req.get('host')}`;
  const trim = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

  function render(req, meta, { noindex = false } = {}) {
    const base = baseUrl(req);
    const url = base + req.path;
    const title = escapeHtml(meta.title);
    const desc = escapeHtml(trim(meta.description, 200));
    let image = meta.image || '';
    if (image.startsWith('/')) image = base + image;
    const tags = [
      `<title>${title}</title>`,
      `<meta name="description" content="${desc}">`,
      noindex ? '<meta name="robots" content="noindex,nofollow">' : `<link rel="canonical" href="${escapeHtml(url)}">`,
      `<meta property="og:site_name" content="${escapeHtml(cfg.siteName)}">`,
      `<meta property="og:type" content="${meta.type || 'website'}">`,
      `<meta property="og:title" content="${title}">`,
      `<meta property="og:description" content="${desc}">`,
      `<meta property="og:url" content="${escapeHtml(url)}">`,
      image ? `<meta property="og:image" content="${escapeHtml(image)}">` : '',
      `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
    ];
    const injected = tags.filter(Boolean).join('\n    ');
    return template.replace('<!--SEO-->', () => injected); // функция: иначе «$&» и «$'» в названии ломают HTML
  }

  const NOINDEX = /^\/(login|register|account|publisher|admin)(\/|$)/;

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(
      ['User-agent: *', 'Allow: /', 'Disallow: /api/', 'Disallow: /admin', 'Disallow: /account', 'Disallow: /publisher', 'Disallow: /login', 'Disallow: /register', '', `Sitemap: ${baseUrl(req)}/sitemap.xml`, ''].join('\n')
    );
  });

  app.get('/sitemap.xml', async (req, res, next) => {
    try {
      const base = baseUrl(req);
      const games = await db.all('SELECT slug, updated_at FROM games ORDER BY id DESC LIMIT 5000');
      const news = await db.all(`SELECT n.slug, n.updated_at ${NEWS_FROM} WHERE ${NEWS_VISIBLE} ORDER BY n.id DESC LIMIT 5000`);
      const urls = [
        [base + '/', null],
        [base + '/games', null],
        [base + '/news', null],
        ...games.map((g) => [`${base}/games/${g.slug}`, g.updated_at]),
        ...news.map((n) => [`${base}/news/${n.slug}`, n.updated_at]),
      ];
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        urls.map(([loc, mod]) => `<url><loc>${escapeHtml(loc)}</loc>${mod ? `<lastmod>${mod.slice(0, 10)}</lastmod>` : ''}</url>`).join('\n') +
        '\n</urlset>';
      res.type('application/xml').send(xml);
    } catch (e) {
      next(e);
    }
  });

  // SPA-«заглушка»: любой путь без расширения отдаёт index.html (с подставленными метатегами)
  app.get('*', async (req, res, next) => {
    try {
      if (req.path.startsWith('/api/') || req.path.startsWith('/art/') || path.extname(req.path)) return next();
      res.set('Cache-Control', 'no-cache');
      let m;
      if ((m = req.path.match(/^\/games\/([a-z0-9-]+)\/?$/))) {
        const g = await db.get('SELECT slug, title, short_desc, developer, cover_url FROM games WHERE slug = ?', [m[1]]);
        if (g) {
          return res.send(
            render(req, {
              title: `${g.title} — системные требования, отзывы, где купить | ${cfg.siteName}`,
              description: `${g.title} от ${g.developer}. ${g.short_desc}`,
              image: g.cover_url || artCover(g.slug),
              type: 'article',
            })
          );
        }
        return res.status(404).send(render(req, { title: `Игра не найдена | ${cfg.siteName}`, description: DEFAULT.description }, { noindex: true }));
      }
      if ((m = req.path.match(/^\/news\/([a-z0-9-]+)\/?$/))) {
        const n = await db.get(`SELECT n.slug, n.title, n.summary, n.cover_url ${NEWS_FROM} WHERE ${NEWS_VISIBLE} AND n.slug = ?`, [m[1]]);
        if (n) {
          return res.send(render(req, { title: `${n.title} | ${cfg.siteName}`, description: n.summary, image: n.cover_url || '', type: 'article' }));
        }
        return res.status(404).send(render(req, { title: `Новость не найдена | ${cfg.siteName}`, description: DEFAULT.description }, { noindex: true }));
      }
      if (req.path === '/games') {
        return res.send(render(req, { title: `Каталог игр для ПК | ${cfg.siteName}`, description: 'Поиск и фильтры по жанрам, магазинам, платформам и рейтингу. Системные требования, отзывы и ссылки на легальные магазины.' }));
      }
      if (req.path === '/news') {
        return res.send(render(req, { title: `Игровые новости | ${cfg.siteName}`, description: 'Новости игровой индустрии от проверенных изданий и редакции GameVault.' }));
      }
      if (NOINDEX.test(req.path)) return res.send(render(req, { title: cfg.siteName, description: DEFAULT.description }, { noindex: true }));
      return res.send(render(req, DEFAULT));
    } catch (e) {
      next(e);
    }
  });
}
