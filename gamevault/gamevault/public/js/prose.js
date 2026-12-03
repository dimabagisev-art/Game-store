import { h } from './dom.js';

// Безопасный мини-Markdown: абзацы, ## / ### заголовки, списки «- », **жирный**, *курсив*, [текст](https://ссылка).
// HTML не разбирается вообще — всё строится через DOM, поэтому вставить скрипт или чужую разметку нельзя.

const INLINE = /\*\*(?=\S)(.+?)(?<=\S)\*\*|\*(?=\S)(.+?)(?<=\S)\*|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;

function inline(s) {
  const out = [];
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1] != null) out.push(h('strong', null, m[1]));
    else if (m[2] != null) out.push(h('em', null, m[2]));
    else out.push(h('a', { href: m[4], target: '_blank', rel: 'noopener noreferrer nofollow ugc' }, m[3]));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

export function renderProse(text) {
  const root = h('div', { class: 'prose' });
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) root.append(h('p', null, inline(para.join('\n'))));
    para = [];
  };
  const flushList = () => {
    if (list) root.append(list);
    list = null;
  };
  for (const line of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    let m;
    if ((m = line.match(/^(#{2,3})\s+(.+)$/))) {
      flushPara();
      flushList();
      root.append(h(m[1].length === 2 ? 'h2' : 'h3', null, inline(m[2])));
    } else if ((m = line.match(/^[-*]\s+(.+)$/))) {
      flushPara();
      if (!list) list = h('ul');
      list.append(h('li', null, inline(m[1])));
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return root;
}
