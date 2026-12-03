import { Router } from 'express';
import { ah, escapeHtml } from './util.js';

// Генерация SVG-обложек и скриншотов-заглушек. Нужна, чтобы у игр без картинок страница выглядела аккуратно,
// и чтобы демо-данные не содержали чужих защищённых авторским правом изображений.

function hash(str) {
  let h = 2166136261;
  for (const c of str) {
    h ^= c.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function rng(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapTitle(title, maxChars) {
  const words = title.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}

const W = 640;
const H = 360;

function palette(seed) {
  const r = rng(seed);
  const h1 = Math.floor(r() * 360);
  const h2 = (h1 + 40 + Math.floor(r() * 120)) % 360;
  return { r, h1, h2 };
}

export function coverSvg(title, slug) {
  const { r, h1, h2 } = palette(hash(slug));
  let shapes = '';
  for (let i = 0; i < 5; i++) {
    const cx = Math.round(r() * W);
    const cy = Math.round(r() * H * 0.8);
    const rad = Math.round(50 + r() * 140);
    const hue = r() > 0.5 ? h1 : h2;
    shapes += `<circle cx="${cx}" cy="${cy}" r="${rad}" fill="hsl(${hue} 85% ${55 + Math.round(r() * 15)}%)" opacity="${(0.12 + r() * 0.2).toFixed(2)}"/>`;
  }
  for (let i = 0; i < 3; i++) {
    const x = Math.round(r() * W);
    const w = Math.round(120 + r() * 220);
    const top = Math.round(80 + r() * 140);
    shapes += `<polygon points="${x - w / 2},${H} ${x},${top} ${x + w / 2},${H}" fill="hsl(${h2} 60% 12%)" opacity="${(0.35 + r() * 0.3).toFixed(2)}"/>`;
  }
  const lines = wrapTitle(title, 17);
  const size = lines.length > 2 || lines.some((l) => l.length > 15) ? 34 : 42;
  const startY = H - 34 - (lines.length - 1) * (size + 4);
  const text = lines
    .map(
      (l, i) =>
        `<text x="34" y="${startY + i * (size + 4)}" font-size="${size}" font-weight="800" fill="#fff" stroke="rgba(0,0,0,.35)" stroke-width="5" paint-order="stroke" font-family="Inter, 'Segoe UI', system-ui, sans-serif" letter-spacing="-0.5">${escapeHtml(l)}</text>`
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(title)}">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1} 70% 32%)"/><stop offset="1" stop-color="hsl(${h2} 75% 20%)"/></linearGradient>
<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.35" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.78"/></linearGradient>
<pattern id="scan" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="1" fill="#fff" opacity="0.045"/></pattern>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>${shapes}
<rect width="${W}" height="${H}" fill="url(#scan)"/>
<rect width="${W}" height="${H}" fill="url(#shade)"/>${text}
</svg>`;
}

export function shotSvg(title, slug, n) {
  const { r, h1, h2 } = palette(hash(`${slug}#${n}`));
  const horizon = Math.round(H * (0.55 + r() * 0.15));
  let city = '';
  let x = -10;
  while (x < W) {
    const w = Math.round(28 + r() * 54);
    const h = Math.round(40 + r() * 140);
    city += `<rect x="${x}" y="${horizon - h}" width="${w}" height="${h + 4}" fill="hsl(${h2} 45% ${8 + Math.round(r() * 8)}%)"/>`;
    for (let k = 0; k < 6; k++) {
      if (r() > 0.55) {
        city += `<rect x="${x + 5 + Math.round(r() * (w - 14))}" y="${horizon - h + 8 + Math.round(r() * (h - 18))}" width="4" height="5" fill="hsl(${(h1 + 40) % 360} 100% 70%)" opacity="0.85"/>`;
      }
    }
    x += w + Math.round(r() * 6);
  }
  const sunX = Math.round(120 + r() * 400);
  const hud = `<rect x="22" y="20" width="150" height="12" rx="6" fill="rgba(0,0,0,.45)"/><rect x="24" y="22" width="${Math.round(60 + r() * 84)}" height="8" rx="4" fill="hsl(${h1} 90% 60%)"/>
<circle cx="${W - 54}" cy="54" r="34" fill="rgba(0,0,0,.4)" stroke="rgba(255,255,255,.4)" stroke-width="2"/><circle cx="${W - 54 + Math.round(r() * 16 - 8)}" cy="${54 + Math.round(r() * 16 - 8)}" r="4" fill="#fff"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(title)} — скриншот ${n}">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${h1} 65% 14%)"/><stop offset="1" stop-color="hsl(${h2} 75% 40%)"/></linearGradient>
<linearGradient id="ground" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${h2} 40% 12%)"/><stop offset="1" stop-color="#05060a"/></linearGradient>
</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>
<circle cx="${sunX}" cy="${horizon - 70}" r="${Math.round(36 + r() * 26)}" fill="hsl(${(h1 + 30) % 360} 95% 70%)" opacity="0.9"/>
${city}
<rect y="${horizon}" width="${W}" height="${H - horizon}" fill="url(#ground)"/>
${hud}
</svg>`;
}

export function artRoutes({ db }) {
  const r = Router();
  const send = (res, svg) => {
    res.set({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    });
    res.send(svg);
  };

  r.get(
    '/game/:slug/cover.svg',
    ah(async (req, res) => {
      const g = await db.get('SELECT title, slug FROM games WHERE slug = ?', [req.params.slug]);
      if (!g) return res.status(404).type('text/plain').send('Not found');
      send(res, coverSvg(g.title, g.slug));
    })
  );

  r.get(
    '/game/:slug/shot/:n.svg',
    ah(async (req, res) => {
      const n = parseInt(req.params.n, 10);
      const g = n >= 1 && n <= 12 ? await db.get('SELECT title, slug FROM games WHERE slug = ?', [req.params.slug]) : null;
      if (!g) return res.status(404).type('text/plain').send('Not found');
      send(res, shotSvg(g.title, g.slug, n));
    })
  );

  return r;
}
