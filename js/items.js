import { h, esc, htmlToText, linkify, fileSize, icon, clamp } from './util.js';
import { media } from './media.js';

export const COLORS = { yellow: 'Лимонный', coral: 'Розовый', mint: 'Зелёный', sky: 'Голубой', lilac: 'Сиреневый', sand: 'Песочный', paper: 'Без цвета' };
export const INKS = { ink: 'Чернила', red: 'Красный', orange: 'Оранжевый', green: 'Зелёный', blue: 'Синий' };
export const NAMES = { note: 'Стикер', text: 'Текст', list: 'Список', image: 'Фото', file: 'Файл', table: 'Таблица', stroke: 'Рисунок', arrow: 'Стрелка', frame: 'Рамка', sheet: 'Лист' };

export const make = {
  note: () => ({ w: 240, h: 160, bh: 160, html: '', color: 'yellow', fs: 16 }),
  text: () => ({ w: 320, h: 40, html: '', fs: 24 }),
  list: () => ({ w: 280, h: 110, title: '', rows: [{ t: '', d: false }], color: 'paper', fs: 16 }),
  table: () => ({ w: 420, h: 120, cells: [['', '', ''], ['', '', ''], ['', '', '']], fs: 15 }),
  frame: () => ({ w: 640, h: 440, title: 'Рамка' }),
};

export function textOf(it) {
  switch (it.type) {
    case 'note': case 'text': return htmlToText(it.html);
    case 'list': return [it.title, ...it.rows.map(r => r.t)].filter(Boolean).join('\n');
    case 'table': return it.cells.map(r => r.join('\t')).join('\n').trim();
    case 'frame': return it.title || '';
    case 'file': case 'sheet': return it.name || '';
  }
  return '';
}

/* ---------- геометрия ---------- */
const PAD = 10;
const N = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] };
/* Мягкая линия связи: выходит из середины стороны заметки и едет вместе с ней.
   side - сторона, закреплённая вручную; без неё сторона выбирается сама. */
export function arrowGeo(it, get) {
  const R = e => (e.id && get(e.id)) || { x: e.x, y: e.y, w: 0, h: 0, free: true }, A = R(it.a), B = R(it.b);
  const gx = Math.max(B.x - A.x - A.w, A.x - B.x - B.w), gy = Math.max(B.y - A.y - A.h, A.y - B.y - B.h);
  const dx = B.x + B.w / 2 - A.x - A.w / 2, dy = B.y + B.h / 2 - A.y - A.h / 2;
  const auto = s => gx >= gy ? (dx * s >= 0 ? 'e' : 'w') : (dy * s >= 0 ? 's' : 'n');
  const at = (r, e, s) => { const n = N[!r.free && e.side || auto(s)], g = r.free ? 0 : 5; return { n, x: r.x + r.w / 2 + n[0] * (r.w / 2 + g), y: r.y + r.h / 2 + n[1] * (r.h / 2 + g) }; };
  const a = at(A, it.a, 1), b = at(B, it.b, -1), d = Math.hypot(b.x - a.x, b.y - a.y);
  if (A.free && B.free) return { x1: a.x, y1: a.y, x2: b.x, y2: b.y, cx1: a.x + (b.x - a.x) / 3, cy1: a.y + (b.y - a.y) / 3, cx2: b.x - (b.x - a.x) / 3, cy2: b.y - (b.y - a.y) / 3 };
  const k = clamp(d * .45, 12, 180);
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y, cx1: a.x + a.n[0] * k, cy1: a.y + a.n[1] * k, cx2: b.x + b.n[0] * k, cy2: b.y + b.n[1] * k };
}
export function bounds(it, get) {
  if (it.type !== 'arrow') return it;
  const e = arrowGeo(it, get), xs = [e.x1, e.x2, e.cx1, e.cx2], ys = [e.y1, e.y2, e.cy1, e.cy2], x = Math.min(...xs) - PAD, y = Math.min(...ys) - PAD;
  return { x, y, w: Math.max(...xs) + PAD - x, h: Math.max(...ys) + PAD - y };
}
export const union = rs => {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const r of rs) { a = Math.min(a, r.x); b = Math.min(b, r.y); c = Math.max(c, r.x + r.w); d = Math.max(d, r.y + r.h); }
  return a === Infinity ? null : { x: a, y: b, w: c - a, h: d - b };
};
export const hits = (a, b, m = 0) => a.x < b.x + b.w + m && a.x + a.w + m > b.x && a.y < b.y + b.h + m && a.y + a.h + m > b.y;

/* Ближайшее свободное место вокруг точки */
export function freeSpot(items, w, hh, cx, cy) {
  const busy = items.filter(i => i.type !== 'arrow' && i.type !== 'frame');
  for (let ring = 0; ring < 40; ring++) {
    const n = ring ? ring * 8 : 1;
    for (let k = 0; k < n; k++) {
      const a = k / n * Math.PI * 2 + Math.PI / 2;
      const r = { x: Math.round(cx - w / 2 + Math.cos(a) * ring * 50), y: Math.round(cy - hh / 2 + Math.sin(a) * ring * 50), w, h: hh };
      if (!busy.some(b => hits(r, b, 14))) return r;
    }
  }
  return { x: cx - w / 2, y: cy - hh / 2 };
}
export function strokePath(p) {
  if (p.length < 3) return `M${p[0]} ${p[1]}l.01 0`;
  let d = `M${p[0]} ${p[1]}`;
  if (p.length === 4) return d + `L${p[2]} ${p[3]}`;
  for (let i = 2; i < p.length - 2; i += 2) d += `Q${p[i]} ${p[i + 1]} ${((p[i] + p[i + 2]) / 2).toFixed(1)} ${((p[i + 1] + p[i + 3]) / 2).toFixed(1)}`;
  return d + `L${p[p.length - 2]} ${p[p.length - 1]}`;
}
/* Убираем лишние точки (Рамер - Дуглас - Пекер), линия выглядит так же, а весит меньше */
export function simplify(p, eps) {
  const n = p.length / 2; if (n < 3) return p;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const st = [[0, n - 1]];
  while (st.length) {
    const [a, b] = st.pop(), ax = p[a * 2], ay = p[a * 2 + 1], dx = p[b * 2] - ax, dy = p[b * 2 + 1] - ay, l = dx * dx + dy * dy;
    let m = 0, mi = 0;
    for (let i = a + 1; i < b; i++) {
      const x = p[i * 2] - ax, y = p[i * 2 + 1] - ay, t = l ? clamp((x * dx + y * dy) / l, 0, 1) : 0, d = Math.hypot(x - t * dx, y - t * dy);
      if (d > m) { m = d; mi = i; }
    }
    if (m > eps) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return p.filter((_, i) => keep[i >> 1]);
}

/* ---------- внешний вид ---------- */
/* Крупный заголовок для взгляда издалека */
function farTitle(it) {
  const t = (textOf(it).split('\n').find(s => s.trim()) || '').trim().slice(0, 48);
  if (!t) return null;
  const long = Math.max(...t.split(/\s+/).map(s => s.length)), w = it.w - 28, hh = Math.max(40, it.h - 24);
  const fs = clamp(Math.min(Math.sqrt(w * hh / (t.length * .85)), w / (long * .62)), 14, 58);
  const e = h('div', { class: 'far-t', 'aria-hidden': 'true' }, t); e.style.fontSize = fs + 'px';
  return e;
}
export function place(it, el, get) {
  if (it.type === 'arrow') return drawArrow(it, el, get);
  el.style.transform = `translate(${it.x}px,${it.y}px)`;
  el.style.zIndex = it.type === 'frame' ? it.z - 1e6 : it.z;
  el.style.width = it.w + 'px';
  if (it.type === 'note') el.style.minHeight = it.bh + 'px';
  else if (['image', 'frame', 'stroke', 'file', 'sheet'].includes(it.type)) el.style.height = it.h + 'px';
  if (it.fs) el.style.fontSize = it.fs + 'px';
  if (it.type === 'image') {
    const i = el.firstChild, c = it.crop || { x: 0, y: 0, w: 1, h: 1 };
    i.style.width = it.w / c.w + 'px'; i.style.height = it.h / c.h + 'px';
    i.style.transform = `translate(${-c.x * it.w / c.w}px,${-c.y * it.h / c.h}px)`;
  }
}
function drawArrow(it, el, get) {
  const e = arrowGeo(it, get), b = bounds(it, get), X = v => +(v - b.x).toFixed(1), Y = v => +(v - b.y).toFixed(1), x2 = X(e.x2), y2 = Y(e.y2);
  const a = Math.atan2(e.y2 - e.cy2, e.x2 - e.cx2), L = Math.min(12, Math.hypot(e.x2 - e.x1, e.y2 - e.y1) / 2), pt = s => `${(x2 - Math.cos(a + s) * L).toFixed(1)} ${(y2 - Math.sin(a + s) * L).toFixed(1)}`;
  const d = `M${X(e.x1)} ${Y(e.y1)}C${X(e.cx1)} ${Y(e.cy1)} ${X(e.cx2)} ${Y(e.cy2)} ${x2} ${y2}`;
  el.style.transform = `translate(${b.x}px,${b.y}px)`; el.style.zIndex = it.z;
  el.innerHTML = `<svg width="${b.w}" height="${b.h}"><path class="hit" d="${d}"/><path class="line ink-${esc(it.color)}" d="${d}${it.head === false ? '' : `M${pt(.5)}L${x2} ${y2}L${pt(-.5)}`}"/></svg>`;
}
export function render(it, el, get) {
  el.className = 'it ' + it.type + (it.color && !['stroke', 'arrow'].includes(it.type) ? ' c-' + it.color : '');
  if (it.type === 'note' || it.type === 'text') {
    const b = h('div', { class: 'body', html: it.html }); linkify(b);
    el.replaceChildren(b);
  } else if (it.type === 'list') {
    el.replaceChildren(h('div', { class: 'lt' + (it.title ? '' : ' none') }, it.title || ''),
      ...it.rows.map((r, i) => h('div', { class: 'row' + (r.d ? ' done' : '') },
        h('button', { type: 'button', class: 'cb', 'data-i': i, role: 'checkbox', 'aria-checked': String(!!r.d), 'aria-label': r.t || 'Пункт', html: icon('check') }), h('span', { class: 'rt' }, r.t))));
    el.querySelectorAll('.rt').forEach(linkify);
  } else if (it.type === 'table') {
    el.replaceChildren(h('table', {}, h('tbody', {}, it.cells.map((r, y) => h('tr', {}, r.map((c, x) => h('td', { 'data-y': y, 'data-x': x }, c)))))));
  } else if (it.type === 'frame') {
    el.replaceChildren(h('div', { class: 'ft' }, it.title || 'Рамка'));
  } else if (it.type === 'image') {
    if (el.firstChild?.tagName !== 'IMG') el.replaceChildren(h('img', { alt: '', draggable: 'false', decoding: 'async' }));
  } else if (it.type === 'file') {
    el.replaceChildren(h('span', { class: 'fi', html: icon('file') }), h('span', { class: 'fn' }, h('b', {}, it.name), h('small', {}, fileSize(it.size))));
  } else if (it.type === 'sheet') {
    if (!el.querySelector('canvas')) el.replaceChildren(h('canvas', { 'aria-hidden': 'true' }), h('b', {}, it.name || 'Лист'));
  } else if (it.type === 'stroke') {
    const d = strokePath(it.pts);
    el.innerHTML = `<svg width="100%" height="100%" viewBox="0 0 ${+it.bw} ${+it.bhh}" preserveAspectRatio="none"><path class="hit" d="${d}"/><path class="line ink-${esc(it.color)}" stroke-width="${+it.sw}" d="${d}"/></svg>`;
  }
  if (['note', 'list', 'sheet'].includes(it.type)) { el.querySelector('.far-t')?.remove(); const t = farTitle(it); if (t) { el.append(t); el.classList.add('has-far'); } }
  place(it, el, get);
}
export async function sharpen(it, el, z) {
  const m = await media(it.blob), img = el.firstChild;
  if (!img) return;
  el.classList.toggle('lost', !m); if (!m) return;
  const need = it.w / (it.crop?.w || 1) * z * devicePixelRatio, src = m.prev && need < m.pw * 1.15 ? m.prev : m.full;
  if (img.getAttribute('src') !== src) img.src = src;
}
