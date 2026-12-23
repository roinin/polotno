export const $ = (s, r = document) => r.querySelector(s);
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const clone = o => o == null ? o : structuredClone(o);
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const coarse = () => matchMedia('(pointer: coarse)').matches || innerWidth < 640;

export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
}

const P = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  select: '<path d="M6 4l12.5 7.2-5.6 1.5-2.8 5.2z"/>',
  hand: '<path d="M8 12V6.5a1.5 1.5 0 013 0V11m0-5.500a1.500 1.500 0 013 0V11m0-3.500a1.500 1.500 0 013 0V14c0 4-2.500 6-5.500 6S7 18.500 5.600 16l-1.300-2.300a1.400 1.400 0 012.400-1.400L8 14"/>',
  text: '<path d="M6 7V5h12v2M12 5v14M9.500 19h5"/>',
  list: '<path d="M4 7l1.500 1.500L8 6M4 16l1.500 1.500L8 15M12 7.500h8M12 16.500h8"/>',
  draw: '<path d="M4 20l1-4.500L16 4.500a1.800 1.800 0 012.600 0l.9.9a1.800 1.800 0 010 2.600L8.500 19z"/>',
  erase: '<path d="M9 19l-4.500-4.500a1.500 1.500 0 010-2l7.500-7.500a1.500 1.500 0 012 0l5 5a1.500 1.500 0 010 2L12.500 19zM8.500 8.500l7 7M8 19h12"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.500"/><path d="M5 17l4.500-4 3 2.500L16 12l4 4"/>',
  table: '<rect x="4" y="5" width="16" height="14" rx="1.500"/><path d="M4 10h16M4 14.500h16M10 5v14"/>',
  frame: '<path d="M7 3v18M17 3v18M3 7h18M3 17h18"/>',
  arrow: '<path d="M5 19L18 6M10 6h8v8"/>',
  file: '<path d="M7 3.500h7l4 4V20a.5.5 0 01-.5.5h-10A.5.5 0 017 20zM14 3.500V8h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  undo: '<path d="M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-3"/>',
  redo: '<path d="M16 5l4 4-4 4M20 9H10a5 5 0 000 10h3"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.500-4.500"/>',
  fit: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.600"/>',
  bold: '<path d="M8 5h5a3.500 3.500 0 010 7H8zM8 12h6a3.500 3.500 0 010 7H8z"/>',
  bullets: '<path d="M5 7h.01M5 12h.01M5 17h.01" stroke-width="2.600"/><path d="M10 7h10M10 12h10M10 17h10"/>',
  bigger: '<path d="M3 18l5-12 5 12M4.800 14h6.400M18 8v6M15 11h6"/>',
  smaller: '<path d="M3 18l5-12 5 12M4.800 14h6.400M15 11h6"/>',
  crop: '<path d="M7 3v14h14M3 7h14v14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  front: '<rect x="4" y="4" width="11" height="11" rx="2" fill="currentColor"/><path d="M18.500 9.500A1.500 1.500 0 0120 11v7.500a1.500 1.500 0 01-1.500 1.500H11a1.500 1.500 0 01-1.500-1.500"/>',
  toback: '<path d="M15 8V5.500A1.500 1.500 0 0013.500 4h-8A1.500 1.500 0 004 5.500v8A1.500 1.500 0 005.500 15H8"/><rect x="9.500" y="9.500" width="10.500" height="10.500" rx="2" fill="currentColor"/><path d="M4.500 4.500h10v5h-5v5h-5z" fill="currentColor" stroke="none" opacity=".25"/>',
  sheet: '<path d="M8 4h10.500A1.500 1.500 0 0120 5.500V16M4 9.500A1.500 1.500 0 015.500 8h9A1.500 1.500 0 0116 9.500v9a1.500 1.500 0 01-1.500 1.500h-9A1.500 1.500 0 014 18.500z"/>',
  open: '<path d="M10 5H6.500A1.500 1.500 0 005 6.500v11A1.500 1.500 0 006.500 19h11a1.500 1.500 0 001.500-1.500V14M14 5h5v5M19 5l-8 8"/>',
  head: '<path d="M4 12h15M13 6l6 6-6 6"/>', rename: '<path d="M4 19h16M7 15l1-3.500L15.500 4l2.500 2.500L10.500 14z"/>',
  trash: '<path d="M5 7h14M10 7V4.500h4V7M7 7l.8 12.500h8.400L17 7"/>',
  row: '<rect x="4" y="4" width="16" height="8" rx="1"/><path d="M12 15v6M9 18h6"/>',
  col: '<rect x="4" y="4" width="8" height="16" rx="1"/><path d="M15 12h6M18 9v6"/>',
  rowx: '<rect x="4" y="4" width="16" height="8" rx="1"/><path d="M9 18h6"/>',
  colx: '<rect x="4" y="4" width="8" height="16" rx="1"/><path d="M15 12h6"/>',
  down: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>', up: '<path d="M12 16V5M7 9l5-5 5 5M5 20h14"/>',
  check: '<path d="M5 12.500l4.500 4.500L19 7"/>', theme: '<circle cx="12" cy="12" r="7.500"/><path d="M12 4.500a7.500 7.500 0 010 15z" fill="currentColor"/>',
};
export const icon = n => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;
export const btn = (ic, label, onclick, cls = '') =>
  h('button', { type: 'button', class: 'ib ' + cls, title: label, 'aria-label': label.replace(/ \(.*\)$/, ''), html: icon(ic), onclick });

/* Пропускаем только простое оформление текста: чужой HTML в заметку не попадёт. */
const OK = new Set(['B', 'STRONG', 'I', 'EM', 'S', 'STRIKE', 'U', 'UL', 'OL', 'LI', 'DIV', 'P', 'BR']);
export function sanitize(html) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  const walk = (src, out) => {
    for (const n of src.childNodes) {
      if (n.nodeType === 3) out.append(n.data);
      else if (n.nodeType === 1) {
        if (['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'SVG', 'svg', 'math'].includes(n.nodeName)) continue;
        if (OK.has(n.nodeName)) { const c = document.createElement(n.nodeName); walk(n, c); out.append(c); }
        else walk(n, out);
      }
    }
  };
  const box = document.createElement('div');
  walk(doc.body, box);
  return box.innerHTML;
}
export const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const textToHtml = t => t.replace(/\r/g, '').split('\n').map(l => `<div>${esc(l) || '<br>'}</div>`).join('');
export const htmlToText = html => String(html ?? '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<(div|p|li|ul|ol)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/\n{2,}/g, '\n').trim();

export function linkify(root) {
  const re = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
  while (w.nextNode()) if (w.currentNode.data.includes('http')) nodes.push(w.currentNode);
  for (const n of nodes) {
    const f = document.createDocumentFragment(); let i = 0;
    for (const m of n.data.matchAll(re)) {
      f.append(n.data.slice(i, m.index), h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer', draggable: 'false' }, m[0]));
      i = m.index + m[0].length;
    }
    f.append(n.data.slice(i)); n.replaceWith(f);
  }
}

let tt;
export function toast(msg, action, fn) {
  const t = $('#toast');
  t.replaceChildren(h('span', {}, msg));
  if (action) t.append(h('button', { type: 'button', onclick: () => { t.classList.remove('on'); fn(); } }, action));
  t.classList.add('on');
  clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), action ? 7000 : 3000);
}
export const plural = (n, a, b, c) => {
  const d = n % 10, e = n % 100;
  return n + ' ' + (d === 1 && e !== 11 ? a : d > 1 && d < 5 && (e < 12 || e > 14) ? b : c);
};
export const fileSize = b => b < 1024 ? b + ' Б' : b < 1048576 ? Math.round(b / 1024) + ' КБ' : (b / 1048576).toFixed(1).replace('.', ',') + ' МБ';
