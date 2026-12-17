// GameVault Gift Studio (только для сотрудников с правом nft.manage): коллекции NFT, библиотека изображений,
// локальный «NFT-стилизатор» (фото → карточка с рамкой, фоном и эффектами), ИИ-генератор (если подключён провайдер).
import { h, clear, modal, toast, confirmBox, fmtDay } from './ui.js';
import { t } from './i18n.js';
import { S } from './state.js';
import * as A from './api.js';
import { can } from './labels.js';
import { nftArt, RARITY, rarityLabel } from './nftart.js';
import { sfx } from './sounds.js';

const errToast = (e) => toast(e.message, { error: true });
const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
const subTabs = (defs, cur, set) => h('div', { class: 'tabs', role: 'tablist' }, defs.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(cur === k), onclick: () => set(k) }, l)));
const PALETTES = [['#1b2a49', '#3b5bdb'], ['#2b1b49', '#9c36b5'], ['#0b3d3a', '#12b886'], ['#4a1d1d', '#f03e3e'], ['#3d2f0b', '#fab005'], ['#0b2f45', '#15aabf'], ['#2d1b3d', '#e64980'], ['#1a1a2e', '#7048e8']];
const SYMS = ['★', '◆', '✦', '☾', '❖', '⚡', '✿', '♛'];

// ---------- локальный NFT-стилизатор ----------
/** Превращает фото в карточку: кадрирование, цветокоррекция по палитре, постеризация, виньетка, узор, рамка редкости, блики. Всё в браузере, ничего никуда не отправляется. */
export async function stylize(file, { palette = PALETTES[0], style = 'neon', symbol = '★', rarity = 'rare', size = 512 } = {}) {
  const bmp = await createImageBitmap(file);
  const cv = document.createElement('canvas'); cv.width = cv.height = size; const g = cv.getContext('2d', { willReadFrequently: true });
  const k = Math.max(size / bmp.width, size / bmp.height), w = bmp.width * k, hh = bmp.height * k;
  const bg = g.createLinearGradient(0, 0, size, size); bg.addColorStop(0, palette[0]); bg.addColorStop(1, palette[1]); g.fillStyle = bg; g.fillRect(0, 0, size, size);
  // узор символов за предметом
  g.save(); g.globalAlpha = 0.14; g.fillStyle = '#fff'; g.font = `${size / 16}px system-ui, sans-serif`; g.textAlign = 'center';
  for (let y = size / 10, r = 0; y < size * 1.05; y += size / 6, r++) for (let x = (r % 2 ? size / 12 : 0); x < size * 1.05; x += size / 6) g.fillText(symbol, x, y);
  g.restore();
  // фото в скруглённой «линзе»
  const inset = size * 0.08, rad = size * 0.14;
  g.save(); g.beginPath(); g.roundRect(inset, inset, size - inset * 2, size - inset * 2, rad); g.clip();
  g.drawImage(bmp, (size - w) / 2, (size - hh) / 2, w, hh);
  const img = g.getImageData(0, 0, size, size), d = img.data;
  const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)], A0 = hex(palette[0]), A1 = hex(palette[1]);
  const levels = style === 'comic' ? 5 : style === 'glass' ? 32 : 9;
  for (let i = 0; i < d.length; i += 4) {
    let l = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
    l = Math.round(l * (levels - 1)) / (levels - 1);
    const m = style === 'glass' ? 0.35 : style === 'comic' ? 0.6 : 0.8; // доля цвета палитры против оригинала
    for (let c = 0; c < 3; c++) { const mapped = A0[c] * (1 - l) + 255 * l * 0.15 + A1[c] * l; d[i + c] = Math.max(0, Math.min(255, d[i + c] * (1 - m) + mapped * m * 1.25)); }
  }
  g.putImageData(img, 0, 0);
  const vg = g.createRadialGradient(size / 2, size / 2, size * 0.25, size / 2, size / 2, size * 0.72); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.45)'); g.fillStyle = vg; g.fillRect(0, 0, size, size);
  g.restore();
  // рамка цвета редкости + свечение
  const col = RARITY[rarity]?.color || '#94a3b8';
  g.save(); g.shadowColor = col; g.shadowBlur = size * 0.04 * (1 + Object.keys(RARITY).indexOf(rarity) / 3); g.lineWidth = size * 0.012 * (1 + Object.keys(RARITY).indexOf(rarity) / 5); g.strokeStyle = col; g.beginPath(); g.roundRect(inset, inset, size - inset * 2, size - inset * 2, rad); g.stroke(); g.restore();
  // блики-искры (детерминированно, без Math.random)
  g.save(); g.fillStyle = '#fff'; for (let i = 0; i < 9; i++) { const x = ((i * 97) % 89) / 89 * size * 0.84 + size * 0.08, y = ((i * 61) % 83) / 83 * size * 0.84 + size * 0.08, r = size * (0.006 + (i % 3) * 0.004); g.globalAlpha = 0.5; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.fillRect(x - r * 3, y - 0.5, r * 6, 1); g.fillRect(x - 0.5, y - r * 3, 1, r * 6); } g.restore();
  bmp.close?.();
  for (const [type, q] of [['image/webp', 0.88], ['image/webp', 0.7], ['image/jpeg', 0.8], ['image/jpeg', 0.6]]) {
    const blob = await new Promise((res) => cv.toBlob(res, type, q));
    if (blob && blob.type === type && blob.size <= 580 * 1024) return { blob, url: URL.createObjectURL(blob) };
  }
  throw new Error(t('Не удалось уменьшить картинку до 600 КБ.'));
}

async function pickImage(onPick) {
  const grid = h('div', { class: 'nftgrid sm' });
  const m = modal({ title: t('Библиотека изображений'), wide: true, body: h('div', { class: 'stack' }, grid), actions: [{ label: t('Закрыть'), kind: 'sec' }] });
  try {
    const r = await A.get('/studio/my-images');
    if (!r.items.length) grid.append(h('div', { class: 'empty', text: t('Пока нет изображений: загрузите своё или создайте в стилизаторе.') }));
    for (const im of r.items) grid.append(h('button', { class: 'nftcard', onclick: () => { onPick(im); m.close(); } }, h('img', { src: im.url, alt: '', loading: 'lazy', style: 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px' }), h('div', { class: 'nc-name', text: ({ upload: t('загружено'), stylized: t('стилизатор'), generated: t('ИИ') })[im.source] || im.source })));
  } catch (e) { errToast(e); }
}

export async function viewStudio(pane) {
  let sub = 'cols'; const bar = h('div'), body = h('div', { class: 'stack' }); pane.append(bar, body);
  const show = async (k) => { sub = k; clear(bar).append(subTabs([['cols', t('Коллекции NFT')], ['images', t('Изображения')], ['stylizer', t('NFT-стилизатор')], ['gen', t('ИИ-генератор')], ['gifts', t('Картинки подарков')]], sub, show)); clear(body); await V[k]().catch(errToast); };
  const V = {
    async cols() {
      const r = await A.get('/admin/nft/collections');
      body.append(h('button', { class: 'btn', onclick: () => editCollection(null, () => show('cols')) }, '+ ' + t('Новая коллекция')));
      if (!r.items.length) body.append(h('div', { class: 'empty', text: t('Коллекций пока нет.') }));
      for (const c of r.items) body.append(h('div', { class: 'hrow' }, h('div', { class: 'grow' }, h('b', { text: c.name }), h('div', { class: 'hint', text: `${({ draft: t('черновик'), published: t('опубликована'), hidden: t('скрыта') })[c.status]} · ${c.minted}/${c.supply} · ${c.basePrice} GVAM` })),
        h('button', { class: 'btn small sec', onclick: () => editCollection(c, () => show('cols')) }, c.status === 'draft' ? t('Править') : t('Открыть'))));
    },
    async images() {
      const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': t('Файл') });
      body.append(h('div', { class: 'notice', text: t('Допустимы PNG, JPEG, WebP до 600 КБ. Тип файла проверяется на сервере по содержимому, а не по расширению.') }), input,
        h('button', { class: 'btn', onclick: async (e) => { const f = input.files[0]; if (!f) return toast(t('Выберите файл'), { error: true }); const b = e.currentTarget; b.disabled = true; try { await A.upload('/studio/images', new Uint8Array(await f.arrayBuffer())); sfx.play('ok'); toast(t('Загружено')); show('images'); } catch (er) { errToast(er); b.disabled = false; } } }, t('Загрузить')));
      const grid = h('div', { class: 'nftgrid sm' }); body.append(h('h3', { text: t('Мои изображения') }), grid);
      const r = await A.get('/studio/my-images');
      for (const im of r.items) grid.append(h('div', { class: 'nftcard' }, h('img', { src: im.url, alt: '', loading: 'lazy', style: 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px' }), h('div', { class: 'nc-name', text: fmtDay(im.at) })));
      if (!r.items.length) grid.append(h('div', { class: 'empty', text: t('Пусто') }));
    },
    async stylizer() {
      const st = { palette: PALETTES[0], style: 'neon', symbol: '★', rarity: 'rare', file: null, out: null };
      const prev = h('div', { class: 'stylprev' }, h('div', { class: 'hint', text: t('Выберите фото, и здесь появится готовая NFT-карточка.') }));
      const file = h('input', { type: 'file', accept: 'image/*', 'aria-label': t('Фото') });
      const pals = h('div', { class: 'row chips' }), syms = h('div', { class: 'row chips' });
      const style = h('select', { 'aria-label': t('Стиль') }, [['neon', t('Неон')], ['comic', t('Комикс')], ['glass', t('Стекло')]].map(([v, l]) => h('option', { value: v, text: l })));
      const rar = h('select', { 'aria-label': t('Редкость') }, Object.keys(RARITY).map((r) => h('option', { value: r, selected: r === 'rare', text: rarityLabel(r) })));
      const save = h('button', { class: 'btn', disabled: true }, t('Сохранить в библиотеку'));
      const drawChips = () => { clear(pals).append(...PALETTES.map((p) => h('button', { type: 'button', class: `palchip ${p === st.palette ? 'on' : ''}`, style: `background:linear-gradient(135deg,${p[0]},${p[1]})`, 'aria-label': t('Палитра'), onclick: () => { st.palette = p; drawChips(); run(); } }))); clear(syms).append(...SYMS.map((s) => h('button', { type: 'button', class: `btn small ${s === st.symbol ? '' : 'sec'}`, onclick: () => { st.symbol = s; drawChips(); run(); } }, s))); };
      let busy = false;
      async function run() {
        if (!st.file || busy) return; busy = true;
        try { st.out = await stylize(st.file, { palette: st.palette, style: style.value, symbol: st.symbol, rarity: rar.value }); clear(prev).append(h('div', { class: `nft nft-xl anim r-${rar.value} ${['legendary', 'mythic'].includes(rar.value) ? 'shimmer' : ''}` }, h('img', { class: 'nft-img', src: st.out.url, alt: '' }), ['legendary', 'mythic'].includes(rar.value) ? h('span', { class: 'nft-shine' }) : null), h('div', { class: 'hint', text: `${Math.round(st.out.blob.size / 1024)} КБ` })); save.disabled = false; }
        catch (e) { errToast(e); } finally { busy = false; }
      }
      file.onchange = () => { st.file = file.files[0] || null; run(); }; style.onchange = run; rar.onchange = run;
      save.onclick = async () => { if (!st.out) return; save.disabled = true; try { const r = await A.upload('/studio/images?source=stylized', new Uint8Array(await st.out.blob.arrayBuffer())); sfx.play('ok'); toast(t('Сохранено в библиотеку')); st.imageId = r.id; } catch (e) { errToast(e); save.disabled = false; } };
      drawChips();
      body.append(h('div', { class: 'notice', text: t('Стилизатор работает в вашем браузере: фото превращается в карточку с цветами палитры, узором, рамкой цвета редкости и бликами. У карточек высокой редкости в мессенджере добавляется анимация блеска и ауры. Фото не отправляется на сторонние сервисы.') }), file,
        h('div', { class: 'row' }, field(t('Стиль'), style), field(t('Редкость'), rar)), field(t('Палитра'), pals), field(t('Символ узора'), syms), prev, save);
    },
    async gen() {
      const st = await A.get('/studio/generator');
      if (!st.configured) { body.append(h('div', { class: 'notice warn' }, h('b', { text: t('Провайдер генерации изображений не подключён.') }), h('p', { text: t('Чтобы включить ИИ-генерацию, владелец задаёт на сервере переменные IMAGEGEN_PROVIDER, IMAGEGEN_URL, IMAGEGEN_KEY и IMAGEGEN_MODEL (подробности — в README). Ключ хранится только на сервере и никогда не попадает в браузер. Подключение платного сервиса — только с вашего разрешения.') }), h('p', { text: t('Пока доступны: загрузка своих картинок и NFT-стилизатор (превращает ваше фото в красивую карточку).') })), h('button', { class: 'btn', onclick: () => show('stylizer') }, t('Открыть NFT-стилизатор'))); return; }
      const prompt = h('textarea', { rows: 3, maxlength: 300, placeholder: t('Опишите картинку (3–300 символов)') }), o = st.options;
      const mk = (arr) => h('select', null, [h('option', { value: '', text: '—' }), ...arr.map((x) => h('option', { value: x, text: x }))]);
      const style = mk(o.styles), theme = mk(o.themes), pal = mk(o.palettes), n = h('select', null, [1, 2, 3, 4].map((x) => h('option', { value: x, text: x }))), res = h('div', { class: 'nftgrid sm' });
      body.append(h('div', { class: 'hint', text: t('Сегодня: всего {a} из {b}, ваших {c} из {d}. Провайдер: {p}.', { a: st.used24h, b: st.limits.daily, c: st.usedByMe24h, d: st.limits.perUser, p: st.provider }) }), prompt, h('div', { class: 'row' }, field(t('Стиль'), style), field(t('Тематика'), theme), field(t('Палитра'), pal), field(t('Вариантов'), n)),
        h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const r = await A.post('/studio/generate', { prompt: prompt.value, style: style.value, theme: theme.value, palette: pal.value, n: Number(n.value) }); clear(res); for (const im of r.items) res.append(h('div', { class: 'nftcard' }, h('img', { src: im.url, alt: '', style: 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px' }))); toast(t('Готово: варианты сохранены в библиотеку')); } catch (er) { errToast(er); } finally { b.disabled = false; } } }, t('Создать варианты')), res);
    },
    async gifts() {
      if (!can(S.me, 'gifts.manage')) { body.append(h('div', { class: 'notice', text: t('Нужно право «gifts.manage».') })); return; }
      const gl = await A.get('/gifts?limit=100').catch(() => ({ items: [] }));
      const gsel = h('select', { 'aria-label': t('Подарок') }, gl.items.map((g) => h('option', { value: g.id, text: `${g.art || '🎁'} ${g.name}` })));
      let chosen = null; const pv = h('div', { class: 'hint', text: t('Изображение не выбрано') });
      body.append(h('div', { class: 'notice', text: t('Картинка подарка — до 512 КБ. Обычные подарки и NFT — разные механики: NFT здесь не создаются.') }), field(t('Подарок'), gsel), h('button', { class: 'btn sec', onclick: () => pickImage((im) => { chosen = im; clear(pv).append(h('img', { src: im.url, alt: '', style: 'width:96px;border-radius:12px' })); }) }, t('Выбрать из библиотеки')), pv,
        h('button', { class: 'btn', onclick: async () => { if (!chosen) return toast(t('Выберите изображение'), { error: true }); try { await A.post(`/studio/gifts/${gsel.value}/image`, { imageId: chosen.id }); sfx.play('ok'); toast(t('Картинка подарка обновлена')); } catch (e) { errToast(e); } } }, t('Применить')));
    },
  };
  await show(sub);
}

// ---------- редактор коллекции ----------
async function editCollection(c0, done) {
  const c = c0 || { name: '', description: '', supply: 100, basePrice: 10, artKind: 'glyph', artGlyph: '', imageId: null, status: 'draft', config: {} };
  const locked = c.status !== 'draft';
  const w = { ...(c.config?.weights || { common: 52, uncommon: 24, rare: 13, epic: 7, legendary: 3, mythic: 1 }) };
  const name = h('input', { value: c.name, maxlength: 40, disabled: locked }), desc = h('textarea', { rows: 2, maxlength: 300, disabled: locked }, c.description), supply = h('input', { type: 'number', min: 1, max: 500, value: c.supply, disabled: locked }), price = h('input', { type: 'number', min: 1, value: c.basePrice, disabled: locked });
  const glyph = h('input', { maxlength: 4, value: c.artGlyph || '', disabled: locked, placeholder: '★' });
  let imageId = c.imageId; const imgPrev = h('div', { class: 'hint', text: imageId ? t('Изображение выбрано') : t('Без изображения: рисуется модель NFT с символами') });
  const pick = h('button', { type: 'button', class: 'btn small sec', disabled: locked, onclick: () => pickImage((im) => { imageId = im.id; clear(imgPrev).append(h('img', { src: im.url, alt: '', style: 'width:72px;border-radius:10px' })); }) }, t('Выбрать картинку'));
  const clearImg = h('button', { type: 'button', class: 'btn small sec', disabled: locked, onclick: () => { imageId = null; imgPrev.textContent = t('Без изображения: рисуется модель NFT с символами'); } }, t('Убрать'));
  const wIn = Object.fromEntries(Object.keys(RARITY).map((r) => [r, h('input', { type: 'number', min: 0, max: 100, step: 0.5, value: w[r], disabled: locked, 'aria-label': rarityLabel(r) })]));
  const prevBox = h('div', { class: 'nftgrid sm' });
  const data = () => ({ name: name.value, description: desc.value, supply: Number(supply.value), basePrice: Number(price.value), artKind: imageId ? 'image' : 'glyph', artGlyph: glyph.value, imageId, rarityWeights: Object.fromEntries(Object.entries(wIn).map(([r, i]) => [r, Number(i.value)])) });
  let id = c.id || null;
  async function saveDraft() { const r = id ? await A.put(`/admin/nft/collections/${id}`, data()) : await A.post('/admin/nft/collections', data()); id = r.collection.id; return r.collection; }
  let salt = 0;
  async function preview() {
    try { await saveDraft(); const r = await A.post(`/admin/nft/collections/${id}/preview`, { salt: salt++ }); clear(prevBox); for (const it of r.items || r) prevBox.append(h('div', { class: 'nftcard' }, nftArt({ ...it, imageId, collection: name.value, supply: Number(supply.value) }, { size: 'sm' }), h('div', { class: 'nc-name', text: `#${it.number} · ${it.price} GVAM` }))); sfx.play('pop'); } catch (e) { errToast(e); }
  }
  const m = modal({ title: c0 ? c.name : t('Новая коллекция'), wide: true, body: h('div', { class: 'stack' },
    locked ? h('div', { class: 'notice', text: t('Коллекция опубликована: её содержимое менять нельзя — экземпляры уже выпущены. Можно скрыть или показать её в рынке.') }) : h('div', { class: 'notice', text: t('Тираж до 500. При публикации выпускаются все экземпляры с уникальными номерами 1…N, каждый со своим паттерном и редкостью по весам ниже. Публикацию отменить нельзя.') }),
    field(t('Название'), name), field(t('Описание'), desc), h('div', { class: 'row' }, field(t('Тираж'), supply), field(t('Начальная цена, GVAM'), price), field(t('Символ'), glyph)), h('div', { class: 'row' }, pick, clearImg), imgPrev,
    h('h4', { class: 'sect', text: t('Веса редкости (относительные)') }), h('div', { class: 'row chips' }, Object.keys(RARITY).map((r) => h('label', { class: 'field', style: 'width:92px' }, h('span', { text: rarityLabel(r) }), wIn[r]))),
    h('div', { class: 'row' }, h('button', { class: 'btn sec', onclick: preview }, t('Предпросмотр (другие варианты)'))), prevBox),
    actions: [
      ...(!locked ? [{ label: t('Сохранить черновик'), stay: true, onClick: async () => { try { await saveDraft(); toast(t('Черновик сохранён')); done(); } catch (e) { errToast(e); } return false; } },
        { label: t('Опубликовать'), stay: true, onClick: async (close) => { try { if (!(await confirmBox(t('Опубликовать коллекцию?'), t('Будут выпущены все экземпляры, и их можно будет купить на рынке. Отменить нельзя.'), { ok: t('Опубликовать') }))) return false; await saveDraft(); await A.post(`/admin/nft/collections/${id}/publish`); sfx.play('ok'); toast(t('Коллекция опубликована')); close(); done(); } catch (e) { errToast(e); return false; } } },
        ...(id ? [{ label: t('Удалить черновик'), kind: 'danger', stay: true, onClick: async (close) => { try { await A.del(`/admin/nft/collections/${id}`); close(); done(); } catch (e) { errToast(e); return false; } } }] : [])] :
        [{ label: c.status === 'hidden' ? t('Показать в рынке') : t('Скрыть из рынка'), stay: true, onClick: async (close) => { try { await A.post(`/admin/nft/collections/${id}/status`, { status: c.status === 'hidden' ? 'published' : 'hidden' }); close(); done(); } catch (e) { errToast(e); return false; } } }]),
      { label: t('Закрыть'), kind: 'sec' }] });
  return m;
}
