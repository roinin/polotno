import * as db from './db.js';
import { $, h, uid, clamp, clone, calm, coarse, btn, icon, sanitize, textToHtml, htmlToText, toast } from './util.js';
import { COLORS, INKS, NAMES, make, textOf, bounds, arrowGeo, union, hits, freeSpot, strokePath, simplify, place, render, sharpen } from './items.js';
import { store, media } from './media.js';
import { cover, askSheet, rename, menu } from './home.js';

const stage = $('#stage'), world = $('#world'), over = $('#over'), bar = $('#bar'), dock = $('#dock'), pen = $('#pen');
let board = null, items = new Map(), els = new Map(), sel = new Set();
let cam = { x: 0, y: 0, z: 1 }, culled = null, tool = 'select', edit = null, crop = null;
let undoS = [], redoS = [], T = null, op = null, space = false, barMode = '', last = { t: 0 };
let penSet = { color: 'ink', sw: 4, erase: false }, noteColor = localStorage.noteColor || 'paper';
const pts = new Map(), get = id => items.get(id), { chan } = db;
let multi = false, target = null;
const FAR = .36, ZMIN = .04, ZMAX = 6;
export const current = () => board;
export const busyNow = () => !!(edit || op || crop || link || waiting.size || document.querySelector('dialog[open]'));

/* ---------- камера ---------- */
const toWorld = (x, y) => ({ x: (x - cam.x) / cam.z, y: (y - cam.y) / cam.z });
const view = (m = 0) => { const a = toWorld(-m * innerWidth, -m * innerHeight); return { x: a.x, y: a.y, w: innerWidth * (1 + 2 * m) / cam.z, h: innerHeight * (1 + 2 * m) / cam.z }; };
const center = () => { const v = view(); return { x: v.x + v.w / 2, y: v.y + v.h / 2 }; };
let queued = false, still, far = null;
function paint() { if (!queued) { queued = true; requestAnimationFrame(flush); } }
function flush() {
  queued = false;
  if (!board) return;
  world.style.transform = `translate3d(${cam.x}px,${cam.y}px,0) scale(${cam.z})`;
  let g = 24 * cam.z; while (g < 16) g *= 2; while (g > 56) g /= 2;
  stage.style.backgroundSize = `${g}px ${g}px`;
  stage.style.backgroundPosition = `${cam.x % g}px ${cam.y % g}px`;
  const f = cam.z < FAR; if (f !== far) { const back = far && !f; far = f; world.classList.toggle('far', f); if (back) for (const id of els.keys()) if (get(id)) measure(get(id)); }
  const v = view();
  if (!culled || v.x < culled.x || v.y < culled.y || v.x + v.w > culled.x + culled.w || v.y + v.h > culled.y + culled.h || culled.w > v.w * 5) cull();
  $('#zoom').textContent = Math.round(cam.z * 100) + '%';
  overlay();
}
function moving() {
  world.classList.add('moving'); clearTimeout(still);
  still = setTimeout(() => { world.classList.remove('moving'); sharpenAll(); saveCam(); }, 160);
}
const saveCam = () => { if (board) localStorage['cam:' + board.id] = JSON.stringify(cam); };
function sharpenAll() { for (const [id, el] of els) { const it = get(id); if (it?.type === 'image') sharpen(it, el, cam.z); } }
function zoomAt(x, y, z) { z = clamp(z, ZMIN, ZMAX); const k = z / cam.z; cam = { x: x - (x - cam.x) * k, y: y - (y - cam.y) * k, z }; moving(); paint(); }
let fly = 0;
function goTo(c) {
  target = c;
  const id = ++fly, from = { ...cam }, t0 = performance.now(), D = 280;
  if (calm() || document.hidden) { cam = c; target = null; moving(); paint(); return; }
  const step = t => {
    if (id !== fly || !board) return;
    const k = clamp((t - t0) / D, 0, 1), e = 1 - (1 - k) ** 3;
    const z = from.z * (c.z / from.z) ** e, m = from.z === c.z ? e : (z - from.z) / (c.z - from.z);
    /* точка в центре экрана движется плавно при любом масштабе */
    cam = { x: from.x + (c.x - from.x) * m, y: from.y + (c.y - from.y) * m, z };
    moving(); flush(); if (k < 1) requestAnimationFrame(step); else target = null;
  };
  requestAnimationFrame(step);
}
function camFor(r, max = 1) {
  const top = 72, bot = 92, side = Math.min(60, innerWidth * .06), W = innerWidth - side * 2, H = innerHeight - top - bot;
  const z = clamp(Math.min(W / r.w, H / r.h), ZMIN, max);
  return { x: side + (W - r.w * z) / 2 - r.x * z, y: top + (H - r.h * z) / 2 - r.y * z, z };
}
export function fit(jump) {
  const r = union([...items.values()].map(i => bounds(i, get)));
  const c = r ? camFor(r) : { x: innerWidth / 2, y: innerHeight / 2, z: 1 };
  if (jump) { cam = c; paint(); } else goTo(c);
}
export function reveal(id) {
  endEdit(); endCrop(); const it = get(id); if (!it) return;
  goTo(camFor(bounds(it, get), 1)); setSel([id]);
}

/* ---------- на экране держим только то, что рядом ---------- */
function mount(it) {
  const el = h('div', { 'data-id': it.id });
  els.set(it.id, el); render(it, el, get); world.append(el);
  if (it.type === 'image') sharpen(it, el, cam.z); if (it.type === 'sheet') fillSheet(it, el);
  return el;
}
async function fillSheet(it, el) {
  const b = await db.get('boards', it.ref), list = b && !b.del ? await db.itemsOf(it.ref) : null; if (!el.isConnected) return;
  el.classList.toggle('gone', !list); if (!list) { el.querySelector('b').textContent = 'Лист удалён'; return; }
  if (it.name !== b.name) { it.name = b.name; el.querySelector('b').textContent = b.name; render(it, el, get); }
  cover(el.querySelector('canvas'), list).catch(console.error);
}
function unmount(id) { els.get(id)?.remove(); els.delete(id); }
const auto = t => t === 'note' || t === 'text' || t === 'list' || t === 'table';
function measure(it) { const el = els.get(it.id); if (el && auto(it.type)) { const v = el.offsetHeight; if (v) it.h = v; } }
function cull(first) {
  const area = view(.6), fresh = [], t0 = performance.now(), budget = first ? 120 : 5; let more = false; /* не больше 5 мс за кадр, чтобы не было рывков */
  for (const it of items.values()) {
    const on = hits(bounds(it, get), area), el = els.get(it.id);
    if (on && !el) { if (fresh.length < 8 || performance.now() - t0 < budget) { mount(it); fresh.push(it); } else more = true; }
    else if (!on && el && edit?.id !== it.id && !sel.has(it.id)) unmount(it.id);
  }
  if (cam.z >= FAR) fresh.forEach(measure);
  culled = more ? null : area;
  if (more) paint();
}
function redraw(id) {
  const it = get(id), el = els.get(id);
  if (!it) return unmount(id);
  if (el) { if (edit?.id !== id) render(it, el, get); } else if (hits(bounds(it, get), view(.6))) mount(it); else return;
  measure(it); if (it.type === 'image') sharpen(it, els.get(id), cam.z);
}
const linked = ids => { const s = new Set(ids), r = []; for (const i of items.values()) if (i.type === 'arrow' && (s.has(i.a.id) || s.has(i.b.id))) r.push(i.id); return r; };
const relink = ids => { for (const id of linked(ids)) { const el = els.get(id); if (el) place(get(id), el, get); } };

/* ---------- изменения, отмена, сохранение ---------- */
function begin(ids) { T ??= new Map(); for (const id of ids) if (!T.has(id)) T.set(id, clone(get(id)) ?? null); }
/* высота текста зависит от шрифтов устройства, сама по себе она не правка */
const sig = i => JSON.stringify(i && auto(i.type) ? { ...i, h: 0 } : i);
function commit(tag) {
  if (!T) return;
  const ch = [], gone = [];
  for (const [id, before] of T) {
    const after = clone(get(id)) ?? null;
    if (!before && !after) gone.push(id);
    else if (sig(before) !== sig(after)) ch.push({ id, before, after });
  }
  T = null;
  const top = undoS.at(-1);
  if (tag && ch.length && top?.tag === tag && Date.now() - top.t < 1200) { for (const c of ch) { const o = top.find(x => x.id === c.id); o ? o.after = c.after : top.push(c); } top.t = Date.now(); redoS = []; }
  else if (ch.length) { undoS.push(Object.assign(ch, { tag, t: Date.now() })); if (undoS.length > 200) undoS.shift(); redoS = []; }
  if (ch.length || gone.length) persist([...ch.map(c => c.id), ...gone]);
  history();
}
function rollback() { if (!T) return; const ids = [...T.keys()]; for (const [id, b] of T) b ? items.set(id, b) : items.delete(id); T = null; ids.forEach(redraw); relink(ids); paint(); }
/* Несохранённое не забываем: копится здесь и пишется снова, пока не получится */
const waiting = new Map(); let again;
function persist(ids) {
  const upd = Date.now();
  for (const id of ids) { const it = get(id); if (it) it.upd = upd; waiting.set(id, it ? clone(it) : { id, board: board.id, del: 1, upd }); }
  return save();
}
async function save() {
  const recs = [...waiting.values()]; if (!recs.length) return; clearTimeout(again);
  try {
    await db.saveItems(recs); recs.forEach(r => { if (waiting.get(r.id) === r) waiting.delete(r.id); }); db.tell(recs);
  } catch (e) {
    console.error(e); again = setTimeout(save, 4000);
    toast(e?.name === 'QuotaExceededError' ? 'На устройстве кончилось место. Правки пока не сохранены, освободи место, я попробую снова' : 'Правки пока не сохранены, пробую ещё раз');
  }
}
const halt = () => { if (op) { op.cancel?.(); op = null; stage.classList.remove('panning'); } };
function travel(from, to, key) {
  halt(); endLink(); endEdit(); endCrop();
  const ch = from.pop(); if (!ch) return;
  for (const c of ch) c[key] ? items.set(c.id, clone(c[key])) : items.delete(c.id);
  to.push(ch);
  const ids = ch.map(c => c.id);
  sel = new Set([...sel].filter(id => items.has(id)));
  ids.forEach(redraw); relink(ids); persist(ids); renderBar(); history(); paint();
}
export const undo = () => travel(undoS, redoS, 'before');
export const redo = () => travel(redoS, undoS, 'after');
function history() { $('#undo').disabled = !undoS.length && !edit; $('#redo').disabled = !redoS.length; $('#hint').hidden = items.size > 0; }
const topZ = () => { let m = 0; for (const i of items.values()) m = Math.max(m, i.z); return m + 1; };

/* ---------- создание ---------- */
function create(type, props, { editing = false } = {}) {
  endEdit(); endCrop();
  const it = { id: uid(), board: board.id, type, z: topZ(), ...props };
  begin([it.id]); items.set(it.id, it);
  render(it, mount(it), get); measure(it); setSel([it.id]);
  if (editing) startEdit(it.id); else commit();
  history(); paint();
  return it;
}
const EDITS = new Set(['note', 'text', 'list', 'table', 'frame']);
function add(type, at, rect) {
  const p = make[type](); if (type === 'note') p.color = noteColor;
  if (rect && rect.w > 40 && rect.h > 40 && type !== 'text') {
    if (type === 'frame') Object.assign(p, rect);
    else { p.w = Math.max(120, rect.w); if (type === 'note') p.bh = p.h = Math.max(60, rect.h); Object.assign(p, { x: rect.x, y: rect.y }); }
  } else {
    if (coarse() && type === 'frame') { p.w = 420; p.h = 420; }
    if (innerWidth < 640 && type === 'table') p.w = 330;
    const c = at ?? center(), s = at ? { x: at.x - (type === 'text' ? 0 : p.w / 2), y: at.y - (type === 'text' ? 20 : 24) } : freeSpot([...items.values()], p.w, p.h, c.x, c.y);
    p.x = Math.round(s.x); p.y = Math.round(s.y);
  }
  const it = create(type, p, { editing: EDITS.has(type) });
  if (!at && !rect) intoView(it);
  return it;
}
function intoView(it) {
  const a = toWorld(4, 60), z2 = toWorld(innerWidth - 4, innerHeight - 76), b = bounds(it, get);
  if (b.x < a.x || b.y < a.y || b.x + b.w > z2.x || b.y + b.h > z2.y) {
    const z = Math.min(clamp(Math.max(cam.z, .7), ZMIN, 1.2), camFor(b, 1.2).z); goTo({ x: innerWidth / 2 - (b.x + b.w / 2) * z, y: (it.h * z > innerHeight * .5 ? innerHeight * .47 : innerHeight * .4) - (b.y + b.h / 2) * z, z });
  }
}
export async function addFiles(files, at) {
  const b = board; let c = at ?? center();
  for (const f of files) {
    let m;
    try { m = await store(f); } catch (e) { console.error(e); toast('Файл «' + f.name + '» не поместился на устройстве'); continue; }
    const here = board === b, img = !!m.w, k = img ? Math.min(1, 420 / Math.max(m.w, m.h)) : 1;
    const w = img ? Math.max(40, m.w * k) : 260, hh = img ? w * m.h / m.w : 64, s = freeSpot(here ? [...items.values()] : await db.itemsOf(b.id), w, hh, c.x, c.y);
    if (!here || board !== b) { /* лист успели закрыть - фото всё равно ляжет на него */
      const rec = { id: uid(), board: b.id, type: img ? 'image' : 'file', z: Date.now() % 1e6, x: s.x, y: s.y, w, h: hh, blob: m.id, name: m.name, size: m.size, upd: Date.now() }; await db.saveItems([rec]); db.tell([rec]); continue;
    }
    const it = create(img ? 'image' : 'file', { x: s.x, y: s.y, w, h: hh, blob: m.id, name: m.name, size: m.size });
    intoView(it);
  }
}
const picker = h('input', { type: 'file', multiple: true, hidden: true });
document.body.append(picker);
picker.onchange = () => { const f = [...picker.files]; picker.value = ''; addFiles(f); };
function pick(accept) { picker.accept = accept; picker.click(); }

/* ---------- выделение ---------- */
function setSel(ids) { endLink(); ids = [...ids]; if (edit && !ids.includes(edit.id)) endEdit(); sel = new Set(ids); if (!sel.size) multi = false; barMode = ''; if (crop && !sel.has(crop.id)) endCrop(); renderBar(); paint(); }
const one = () => sel.size === 1 ? get([...sel][0]) : null;
function box() { return union([...sel].map(get).filter(Boolean).map(i => bounds(i, get))); }
const HANDLES = { note: 'nw ne sw se e s', list: 'e w', text: 'nw ne sw se e w', table: 'e w', frame: 'nw ne sw se n e s w', image: 'nw ne sw se n e s w', stroke: 'nw ne sw se', file: '', sheet: 'nw ne sw se' };
const boxEl = h('div', { class: 'sel' }), many = h('div', { class: 'many' }), marq = h('div', { class: 'marq', hidden: true });
const guides = [h('div', { class: 'guide' }), h('div', { class: 'guide' })]; guides.forEach(g => { g.hidden = true; });
over.append(many, boxEl, marq, ...guides);
const LINKS = new Set(['note', 'text', 'list', 'table', 'image', 'file', 'sheet']);
let handleKey = '';
function overlay() {
  const it = one(), b = sel.size ? box() : null;
  if (link) drawLink();
  const show = b && !op?.quiet;
  boxEl.hidden = !show;
  if (show) {
    const arrow = it?.type === 'arrow';
    boxEl.style.transform = `translate(${b.x * cam.z + cam.x}px,${b.y * cam.z + cam.y}px)`;
    boxEl.style.width = b.w * cam.z + 'px'; boxEl.style.height = b.h * cam.z + 'px';
    boxEl.classList.toggle('bare', arrow); boxEl.classList.toggle('cropping', !!crop);
    const size = b ? Math.min(b.w, b.h) * cam.z : 0, trim = k => size < 40 ? '' : size < 84 ? k.split(' ').filter(x => x.length > 1 || (it.type === 'list' || it.type === 'table' || it.type === 'text')).join(' ') : k, links = it && !crop && !link && LINKS.has(it.type) && !op && b.w * cam.z > 44, key = !it ? '' : arrow ? 'a b' : trim(HANDLES[it.type]) + (links ? ' +n +e +s +w' : '');
    if (key !== handleKey) { handleKey = key; boxEl.replaceChildren(...key.split(' ').filter(Boolean).map(k => k[0] === '+' ? h('i', { 'data-l': k[1], class: 'lk lk-' + k[1], title: 'Связать с заметкой', html: icon('plus') }) : h('i', { 'data-h': k, class: 'h h-' + k }))); }
    if (arrow) {
      const g = els.get(it.id)?.querySelector('.hit')?.getAttribute('d')?.match(/-?[\d.]+(?:e-?\d+)?/g)?.map(Number);
      if (g) [...boxEl.children].forEach((c, i) => { c.style.left = g[i * 6] * cam.z + 'px'; c.style.top = g[i * 6 + 1] * cam.z + 'px'; });
    }
  }
  if (sel.size > 1 && sel.size < 200 && !op?.quiet) {
    many.replaceChildren(...[...sel].map(id => { const r = bounds(get(id), get), e = h('i'); e.style.cssText = `transform:translate(${r.x * cam.z + cam.x}px,${r.y * cam.z + cam.y}px);width:${r.w * cam.z}px;height:${r.h * cam.z}px`; return e; }));
  } else if (many.firstChild) many.replaceChildren();
  placeBar(b);
}
function placeBar(b) {
  const on = !!b && !op && !link && !!bar.childElementCount;
  bar.classList.toggle('on', on); bar.inert = !on;
  if (!on) return;
  const vv = visualViewport, vh = vv?.height ?? innerHeight, W = bar.offsetWidth, H = bar.offsetHeight;
  const x = b.x * cam.z + cam.x + b.w * cam.z / 2 - W / 2, gap = one() && LINKS.has(one().type) && !crop ? 46 : 14, top = b.y * cam.z + cam.y - H - (get([...sel][0])?.type === 'frame' ? 40 : gap), bot = (b.y + b.h) * cam.z + cam.y + gap;
  const y = top > 62 ? top : bot + H < vh - 84 ? bot : 66;
  bar.style.transform = `translate(${Math.round(clamp(x, 8, Math.max(8, innerWidth - W - 8)))}px,${Math.round(y)}px)`;
}
const change = (fn, ids = [...sel], tag) => { const own = !edit; if (own) begin(ids); ids.forEach(id => { fn(get(id)); redraw(id); const el = els.get(id); if (el && edit) place(get(id), el, get); measure(get(id)); }); relink(ids); if (own) commit(tag); renderBar(); paint(); };

const isPhone = () => coarse(), byZ = () => [...sel].sort((a, b) => get(a).z - get(b).z);
function renderBar() {
  const it = one(), kids = [], types = new Set([...sel].map(id => get(id)?.type));
  bar.replaceChildren();
  if (!sel.size) return;
  const only = (...t) => [...types].every(x => t.includes(x));
  const colors = only('note', 'list') ? COLORS : only('stroke', 'arrow') ? INKS : null;
  if (crop) { bar.append(btn('check', 'Готово (Enter)', endCrop), btn('fit', 'Вернуть всё фото', uncrop)); return; }
  if (barMode === 'color' && colors) {
    for (const [k, n] of Object.entries(colors)) bar.append(h('button', { type: 'button', class: `sw c-${k} ink-${k}`, title: n, 'aria-label': n, 'aria-pressed': String([...sel].every(id => get(id).color === k)), onclick: () => {
      barMode = ''; if (types.has('note')) { noteColor = localStorage.noteColor = k; dockColor(); } change(i => { i.color = k; });
      if (edit) { const el = els.get(edit.id); el.className = el.className.replace(/c-\w+/, 'c-' + k); }
    } }));
    return;
  }
  if (edit) kids.push(btn('check', 'Готово (Esc)', () => endEdit()));
  if (colors) kids.push(h('button', { type: 'button', class: `sw c-${it?.color ?? 'paper'} ink-${it?.color ?? 'ink'}`, title: 'Цвет', 'aria-label': 'Цвет', onclick: () => { barMode = 'color'; renderBar(); paint(); } }));
  if (only('note', 'text')) kids.push(btn('bold', 'Жирный (Ctrl+B)', () => format('bold')), btn('bullets', 'Маркированный список', () => format('insertUnorderedList')));
  if (only('note', 'text', 'list', 'table')) kids.push(btn('smaller', 'Текст меньше', () => change(i => { i.fs = Math.max(8, Math.round(i.fs / 1.2)); })), btn('bigger', 'Текст больше', () => change(i => { i.fs = Math.min(400, Math.round(i.fs * 1.2)); })));
  if (it?.type === 'image') kids.push(btn('crop', 'Обрезать', () => startCrop(it.id)), btn('down', 'Скачать', () => download(it)));
  if (it?.type === 'file') kids.push(btn('down', 'Скачать', () => download(it)));
  if (it?.type === 'table') kids.push(...[['row', 'Добавить строку', c => c.push(c[0].map(() => ''))], ['col', 'Добавить столбец', (c, i) => { i.w *= (c[0].length + 1) / c[0].length; c.forEach(r => r.push('')); }],
    ['rowx', 'Убрать последнюю строку', c => c.length > 1 && c.pop()], ['colx', 'Убрать последний столбец', (c, i) => { if (c[0].length > 1) { i.w *= (c[0].length - 1) / c[0].length; c.forEach(r => r.pop()); } }]].map(([ic, n, f]) => btn(ic, n, () => { endEdit(); change(i => f(i.cells, i)); })));
  if (it?.type === 'sheet') kids.push(btn('open', 'Открыть лист (Enter)', () => openSheet(it)), btn('rename', 'Переименовать лист', async () => { const s = await db.get('boards', it.ref); if (s && !s.del) rename(s, () => { begin([it.id]); it.name = s.name; redraw(it.id); commit(); }); }));
  if (only('arrow')) { const on = [...sel].every(id => get(id).head !== false), k = btn('head', on ? 'Убрать наконечник' : 'Добавить наконечник', () => change(i => { i.head = !on; })); k.setAttribute('aria-pressed', String(on)); kids.push(k); }
  if (!edit) {
    kids.push(btn('more', 'Ещё действия', e => { const at = e.currentTarget; menu(at, [
      ['Дублировать', duplicate],
      ...(it && LINKS.has(it.type) ? [['Новая связанная заметка', () => grow(it, 'e')]] : []),
      ...(isPhone() ? [['Выбрать несколько', () => { multi = true; toast('Нажимай на заметки, чтобы добавить их к выбранным'); }]] : []),
      ...(branch().size > sel.size ? [['Выделить всю ветку', () => setSel(branch())]] : []),
      ...(only('arrow') ? [] : [['Переместить на другой лист', () => moveMenu(at)]]),
      ...(only('frame') ? [] : [['На передний план', () => { let z = topZ(); change(i => { i.z = z++; }, byZ()); }], ['На задний план', () => { let z = 0; for (const i of items.values()) z = Math.min(z, i.z); z -= sel.size; change(i => { i.z = z++; }, byZ()); }]]),
    ]); }));
  }
  kids.push(btn('trash', 'Удалить (Delete)', remove));
  bar.append(...kids);
}
function format(cmd) {
  if (edit) { document.execCommand(cmd); edit.sync(); return; }
  /* без открытия редактора: работает и для заметок за краем экрана, одним шагом отмены */
  const box = h('div', { contenteditable: 'true', class: 'offstage' }); document.body.append(box);
  change(i => { box.innerHTML = i.html; box.focus({ preventScroll: true }); getSelection().selectAllChildren(box); document.execCommand(cmd); i.html = sanitize(box.innerHTML); }, [...sel].filter(id => get(id).html));
  getSelection().removeAllRanges(); box.remove();
}
export function remove() {
  halt();
  if (edit) { const id = edit.id; endEdit(); if (!get(id)) return; sel = new Set([id]); }
  endCrop();
  const ids = [...new Set([...sel, ...linked(sel)])]; if (!ids.length) return;
  begin(ids); ids.forEach(id => { items.delete(id); unmount(id); }); setSel([]); commit();
}
/* ---------- дерево: связанные заметки ---------- */
function branch() {
  const s = new Set([...sel].filter(id => get(id)?.type !== 'arrow')), q = [...s], out = new Map(), links = new Set();
  for (const i of items.values()) if (i.type === 'arrow' && i.a.id && i.b.id) (out.get(i.a.id) ?? out.set(i.a.id, []).get(i.a.id)).push(i);
  while (q.length) for (const l of out.get(q.pop()) || []) { links.add(l.id); if (get(l.b.id) && !s.has(l.b.id)) { s.add(l.b.id); q.push(l.b.id); } }
  return s;
}
const child = (p, x, y, w = 220, hh = 100) => ({ ...make.note(), x: Math.round(x), y: Math.round(y), w, h: hh, bh: hh, color: p.color && p.type !== 'table' && COLORS[p.color] ? p.color : 'paper' });
function join(a, b) { const l = { id: uid(), board: board.id, type: 'arrow', z: topZ(), color: 'ink', head: false, x: 0, y: 0, w: 0, h: 0, a, b }; begin([l.id]); items.set(l.id, l); mount(l); return l; }
/* нажатие на плюс: новая заметка с нужной стороны, рядом с уже связанными */
function grow(p, side) {
  endEdit(); if (!get(p.id)) return;
  const kin = [...items.values()].filter(i => i.type === 'arrow' && i.a.id === p.id && i.b.id).map(i => get(i.b.id)).filter(Boolean), w = 220, hh = 100, hor = side === 'e' || side === 'w';
  let x = side === 'e' ? p.x + p.w + 88 : side === 'w' ? p.x - 88 - w : p.x + p.w / 2 - w / 2, y = side === 's' ? p.y + p.h + 72 : side === 'n' ? p.y - 72 - hh : p.y + p.h / 2 - hh / 2;
  const row = kin.filter(k => hor ? (side === 'e' ? k.x >= p.x + p.w : k.x + k.w <= p.x) : (side === 's' ? k.y >= p.y + p.h : k.y + k.h <= p.y));
  if (row.length) hor ? y = Math.max(...row.map(k => k.y + k.h)) + 24 : x = Math.max(...row.map(k => k.x + k.w)) + 24;
  const busy = [...items.values()].filter(i => i.type !== 'arrow' && i.type !== 'frame' && i.type !== 'stroke');
  for (let n = 0; n < 200; n++) { const c = busy.find(k => hits({ x, y, w, h: hh }, k, 12)); if (!c) break; hor ? y = c.y + c.h + 24 : x = c.x + c.w + 24; }
  const n = create('note', child(p, x, y), { editing: true }); join({ id: p.id, x: 0, y: 0 }, { id: n.id, x: 0, y: 0 }); intoView(n); paint();
}

/* ---------- листы внутри листа и перенос ---------- */
const openSheet = async it => { const s = await db.get('boards', it.ref); if (!s || s.del) return toast('Этот лист удалён'); location.hash = it.ref; };
async function addSheet(at) {
  const b = board, s = await askSheet(b.id); if (!s || board !== b) return;
  const w = 260, hh = 190, c = at ?? center(), p = at ? { x: at.x - w / 2, y: at.y - 24 } : freeSpot([...items.values()], w, hh, c.x, c.y);
  intoView(create('sheet', { x: Math.round(p.x), y: Math.round(p.y), w, h: hh, ref: s.id, name: s.name }));
}
async function moveMenu(at) {
  const bs = (await db.boards()).filter(b => b.id !== board?.id); if (!bs.length) return toast('Других листов пока нет');
  menu(at, bs.map(b => [b.name, () => moveTo(b)]));
}
async function moveTo(dest) {
  endEdit(); endCrop();
  const src = board, ids = new Set(sel);
  for (const id of sel) if (get(id).type === 'frame') inside(get(id)).forEach(i => ids.add(i));
  for (const i of items.values()) if (i.type === 'arrow') { const whole = [i.a, i.b].every(e => !e.id || ids.has(e.id)) && (i.a.id || i.b.id || sel.has(i.id)); whole ? ids.add(i.id) : ids.delete(i.id); }
  if (!ids.size) return;
  const cut = linked(ids).filter(id => !ids.has(id)), orig = [...ids, ...cut].map(id => clone(get(id)));
  const there = await db.itemsOf(dest.id); if (board !== src) return;
  const from = union([...ids].map(get).filter(i => i.type !== 'arrow')) ?? { x: 0, y: 0 }, to = union(there.filter(i => i.type !== 'arrow')), dx = (to ? to.x : 0) - from.x, dy = (to ? to.y + to.h + 40 : 0) - from.y, upd = Date.now();
  let z = Math.max(0, ...there.map(i => i.z));
  const recs = orig.filter(i => ids.has(i.id)).sort((a, b) => a.z - b.z).map(i => { const n = clone(i); n.board = dest.id; n.upd = upd; n.z = i.type === 'frame' ? i.z : ++z; if (n.type === 'arrow') for (const k of ['a', 'b']) { n[k].x += dx; n[k].y += dy; } else { n.x += dx; n.y += dy; } return n; });
  const say = () => { chan?.postMessage({ board: src.id, ids: orig.map(i => i.id) }); chan?.postMessage({ board: dest.id, ids: recs.map(i => i.id) }); };
  try { await db.saveItems([...recs, ...cut.map(id => ({ id, board: src.id, del: 1, upd }))]); } catch (e) { console.error(e); return toast('Не удалось переместить'); }
  /* отмена на этом листе больше не должна трогать уехавшие заметки */
  const all = new Set(orig.map(i => i.id)), trim = s => s.map(c => c.filter(x => !all.has(x.id))).filter(c => c.length); undoS = trim(undoS); redoS = trim(redoS);
  if (board === src) { all.forEach(id => { items.delete(id); unmount(id); }); setSel([]); history(); }
  say();
  toast('Перемещено на лист «' + dest.name + '»', 'Вернуть', async () => {
    const back = orig.map(i => ({ ...i, upd: Date.now() })); await db.write('items', back); say();
    if (board?.id === src.id) { back.forEach(i => items.set(i.id, clone(i))); back.forEach(i => redraw(i.id)); history(); paint(); }
    else if (board?.id === dest.id) { recs.forEach(i => { items.delete(i.id); sel.delete(i.id); redraw(i.id); }); renderBar(); history(); paint(); }
  });
}
const inside = f => [...items.values()].filter(i => i.type !== 'arrow' && i.id !== f.id && i.x + i.w / 2 > f.x && i.x + i.w / 2 < f.x + f.w && i.y + i.h / 2 > f.y && i.y + i.h / 2 < f.y + f.h && (i.type !== 'frame' || i.w * i.h < f.w * f.h)).map(i => i.id);
function paste(list, dx, dy) {
  const map = new Map(list.map(i => [i.id, uid()])); let z = topZ();
  const out = clone(list).sort((a, b) => a.z - b.z).map(i => {
    i.id = map.get(i.id); i.board = board.id; i.z = z++; delete i.upd;
    if (i.type === 'arrow') for (const k of ['a', 'b']) i[k] = i[k].id && map.has(i[k].id) ? { ...i[k], id: map.get(i[k].id) } : { x: i[k].x + dx, y: i[k].y + dy };
    else { i.x += dx; i.y += dy; }
    return i;
  });
  begin(out.map(i => i.id)); out.forEach(i => items.set(i.id, i)); out.forEach(i => redraw(i.id)); commit(); setSel(out.map(i => i.id));
}
/* рамка берёт с собой всё, что в ней лежит, и стрелки между этими заметками */
function group() {
  const s = new Set(sel); for (const id of sel) if (get(id).type === 'frame') inside(get(id)).forEach(i => s.add(i));
  for (const i of items.values()) if (i.type === 'arrow' && i.a.id && i.b.id && s.has(i.a.id) && s.has(i.b.id)) s.add(i.id);
  return s;
}
function snapshot() { /* у привязанных стрелок запоминаем и точки, чтобы стрелка жила отдельно */
  return [...group()].map(id => { const i = clone(get(id)); if (i.type === 'arrow') for (const k of ['a', 'b']) { const t = i[k].id && get(i[k].id); if (t) Object.assign(i[k], { x: t.x + t.w / 2, y: t.y + t.h / 2 }); } return i; });
}
/* что едет вместе с выделенным: содержимое рамок и свободные концы стрелок внутри них */
function movers() {
  const ids = new Set(sel), ends = new Map(), fr = [...sel].map(get).filter(i => i.type === 'frame'); fr.forEach(f => inside(f).forEach(i => ids.add(i)));
  for (const i of items.values()) if (i.type === 'arrow') { const k = ['a', 'b'].filter(k => !i[k].id && (sel.has(i.id) || fr.some(f => hits({ x: i[k].x, y: i[k].y, w: 0, h: 0 }, f)))); if (k.length) { ids.add(i.id); ends.set(i.id, k); } }
  const from = new Map([...ids].map(id => [id, clone(get(id))]));
  return { ids, shift(dx, dy) { for (const [id, o] of from) { const i = get(id); if (i.type === 'arrow') for (const k of ends.get(id) || []) i[k] = { x: o[k].x + dx, y: o[k].y + dy }; else { i.x = Math.round((o.x + dx) * 10) / 10; i.y = Math.round((o.y + dy) * 10) / 10; } } } };
}
function duplicate() { if (sel.size) paste(snapshot(), 28, 28); }
async function download(it) {
  const m = await media(it.blob); if (!m) return toast('Файл не найден на этом устройстве');
  const ext = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }[m.type], n = it.name || m.name || 'файл'; /* сжатое фото могло сменить формат */
  h('a', { href: m.full, download: ext && it.type === 'image' && !/\.jpeg$/i.test(n) ? n.replace(/\.[^.]+$/, '') + '.' + ext : n }).click();
}

/* ---------- правка текста ---------- */
function caret(el, all) { el.focus({ preventScroll: true }); const r = document.createRange(); r.selectNodeContents(el); if (!all) r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
const plain = el => { el.contentEditable = 'true'; try { el.contentEditable = 'plaintext-only'; } catch { /* старый браузер */ } };
const blank = i => i && (i.type === 'text' ? !i.html : i.type === 'list' && !textOf(i)), editIds = () => (T ? [...T.keys()] : [edit.id]).filter(id => !blank(get(id)));
function startEdit(id, ev) {
  if (edit?.id === id) return;
  endEdit(); endCrop();
  const it = get(id), el = els.get(id); if (!it || !el || !EDITS.has(it.type)) return;
  begin([id]); if (!sel.has(id) || sel.size > 1) sel = new Set([id]);
  if (cam.z < .5) { const z = .9, c = { x: it.x + it.w / 2, y: it.y + Math.min(it.h, 300) / 2 }; goTo({ x: innerWidth / 2 - c.x * z, y: innerHeight * .4 - c.y * z, z }); }
  let timer; const E = edit = { id, el, sync() { E.read(); measure(it); relink([id]); paint(); clearTimeout(timer); keepVisible(); timer = setTimeout(() => edit === E && persist(editIds()), 600); }, read() {}, stop: () => clearTimeout(timer) };
  el.querySelector('.far-t')?.remove(); el.classList.remove('has-far'); el.classList.add('editing');
  if (it.type === 'note' || it.type === 'text') {
    const b = E.body = el.querySelector('.body'); b.innerHTML = it.html; b.contentEditable = 'true';
    E.read = () => { it.html = sanitize(b.innerHTML); if (!htmlToText(it.html)) it.html = ''; };
    caret(b);
  } else if (it.type === 'frame') {
    const b = E.body = el.querySelector('.ft'); b.textContent = it.title; plain(b); caret(b, true);
    E.read = () => { it.title = b.textContent.trim(); };
  } else if (it.type === 'list') {
    const lt = el.querySelector('.lt'); lt.classList.remove('none'); lt.dataset.ph = 'Название списка'; plain(lt);
    const ready = r => { const t = r.querySelector('.rt'); t.textContent = t.textContent; t.dataset.ph = 'Пункт'; plain(t); };
    el.querySelectorAll('.row').forEach(ready);
    E.read = () => {
      it.title = lt.textContent.trim();
      it.rows = [...el.querySelectorAll('.row')].map(r => ({ t: r.querySelector('.rt').textContent, d: r.classList.contains('done') }));
    };
    const newRow = t => { const n = h('div', { class: 'row' }, h('button', { type: 'button', class: 'cb', html: icon('check'), 'aria-label': 'Отметить' }), h('span', { class: 'rt' }, t)); ready(n); return n; };
    const head = n => { const t = n.querySelector('.rt'); caret(t); getSelection().collapse(t, 0); };
    const atStart = t => { const s = getSelection().getRangeAt(0), q = document.createRange(); q.selectNodeContents(t); q.setEnd(s.startContainer, s.startOffset); return !q.toString(); };
    E.lines = l => { let r = getSelection().anchorNode?.parentElement?.closest('.row') ?? (getSelection().anchorNode?.closest?.('.row')) ?? [...el.querySelectorAll('.row')].at(-1); document.execCommand('insertText', false, l[0]); for (const t of l.slice(1)) { const n = newRow(t); r.after(n); r = n; } caret(r.querySelector('.rt')); E.sync(); };
    E.key = e => {
      const r = e.target.closest?.('.row');
      if (e.key === 'Enter') {
        e.preventDefault();
        const t = r?.querySelector('.rt'); let tail = '';
        if (t) { const s = getSelection().getRangeAt(0); s.deleteContents(); const q = document.createRange(); q.selectNodeContents(t); q.setStart(s.endContainer, s.endOffset); tail = q.toString(); q.deleteContents(); }
        const n = newRow(tail); if (r) r.after(n); else lt.after(n); head(n); E.sync();
      } else if (e.key === 'Backspace' && r && getSelection().isCollapsed && atStart(r.querySelector('.rt')) && r.previousElementSibling?.matches('.row')) {
        e.preventDefault(); const p = r.previousElementSibling.querySelector('.rt'), n = p.textContent.length, add = r.querySelector('.rt').textContent; r.remove(); p.textContent += add; caret(p); if (p.firstChild) getSelection().collapse(p.firstChild, n); E.sync();
      }
    };
    const hit = ev?.target?.closest?.('.rt,.lt'); caret(hit && el.contains(hit) ? hit : el.querySelector('.row:last-of-type .rt'));
  } else if (it.type === 'table') {
    const cells = () => [...el.querySelectorAll('td')]; cells().forEach(plain);
    E.read = () => { it.cells = [...el.querySelectorAll('tr')].map(r => [...r.children].map(c => c.innerText.replace(/\n$/, ''))); };
    E.key = e => {
      if (e.key !== 'Tab') return; e.preventDefault();
      let all = cells(), i = all.indexOf(e.target.closest('td')) + (e.shiftKey ? -1 : 1);
      if (i >= all.length) { const tr = h('tr', {}, it.cells[0].map(() => h('td'))); el.querySelector('tbody').append(tr); [...tr.children].forEach(plain); E.sync(); all = cells(); }
      if (all[i]) caret(all[i], true);
    };
    const td = ev?.target?.closest?.('td'); caret(td && el.contains(td) ? td : cells()[0]);
  }
  el.oninput = e => {
    if (E.body && it.type !== 'frame' && e.data === ' ') { /* «- » в начале строки превращается в список */
      const s = getSelection(), n = s.anchorNode;
      if (n?.nodeType === 3 && /^[-•*][ \u00a0]$/.test(n.data.slice(0, s.anchorOffset)) && !n.parentElement.closest('li') && !n.previousSibling) { n.deleteData(0, s.anchorOffset); document.execCommand('insertUnorderedList'); }
    }
    E.sync();
  };
  measure(it); renderBar(); history(); paint(); keepVisible();
}
export function endEdit() {
  if (!edit) return;
  const E = edit, it = get(E.id); E.read(); E.stop(); edit = null;
  E.el.oninput = null; getSelection().removeAllRanges(); if (E.el.contains(document.activeElement)) document.activeElement.blur();
  if (it.type === 'list') { it.rows = it.rows.filter(r => r.t.trim()); if (!it.rows.length) it.rows = [{ t: '', d: false }]; }
  const empty = it.type === 'text' ? !it.html : it.type === 'list' ? !textOf(it) : false;
  if (empty) { const l = linked([it.id]); begin(l); [it.id, ...l].forEach(i => { items.delete(i); unmount(i); sel.delete(i); }); }
  else redraw(it.id);
  if (E.clash && !empty && textOf(E.clash) !== textOf(it)) { /* эту же заметку правили в другом окне - вторую версию кладём рядом */
    const c = { ...E.clash, id: uid(), x: it.x + it.w + 24, y: it.y, z: topZ() }; begin([c.id]); items.set(c.id, c); mount(c); toast('Заметку меняли в другом окне. Вторая версия лежит рядом');
  }
  commit(); renderBar(); paint();
}
/* клавиатура телефона не должна закрывать заметку */
function keepVisible() {
  const vv = visualViewport; if (!edit || !vv) return; if (scrollY) scrollTo(0, 0);
  const s = getSelection(); if (!s.rangeCount || !edit.el.contains(s.anchorNode)) return;
  let r = s.getRangeAt(0).getClientRects()[0];
  if (!r) { const n = s.anchorNode, c = n.nodeType === 1 ? n.childNodes[Math.min(s.anchorOffset, n.childNodes.length - 1)] : n; r = (c?.nodeType === 1 ? c : n.nodeType === 1 ? n : n.parentElement).getBoundingClientRect(); }
  const to = target ?? cam, at = y => (y - cam.y) / cam.z * to.z + to.y, top = at(r.top), bot = Math.min(at(r.bottom), top + 60), low = vv.height - (vv.height > innerHeight - 120 ? 90 : 24);
  if (bot > low) goTo({ ...to, y: to.y + low - 40 - bot }); else if (top < 70) goTo({ ...to, y: to.y + 130 - top });
}
visualViewport?.addEventListener('resize', keepVisible);

/* ---------- обрезка фото ---------- */
const full = i => { const c = i.crop || { x: 0, y: 0, w: 1, h: 1 }, w = i.w / c.w, hh = i.h / c.h; return { x: i.x - c.x * w, y: i.y - c.y * hh, w, h: hh }; };
const setCrop = (i, f) => { i.crop = { x: (i.x - f.x) / f.w, y: (i.y - f.y) / f.h, w: i.w / f.w, h: i.h / f.h }; };
async function startCrop(id) {
  endEdit(); if (crop) return; const it = get(id), f = full(it), m = await media(it.blob); if (!m || !get(id)) return;
  begin([id]); const g = h('img', { class: 'ghost', src: m.prev || m.full, alt: '' });
  g.style.cssText = `width:${f.w}px;height:${f.h}px;transform:translate(${f.x}px,${f.y}px);z-index:${it.z}`;
  crop = { id, f, g }; els.get(id).before(g); setSel([id]);
}
function endCrop() { if (!crop) return; crop.g.remove(); crop = null; commit(); renderBar(); paint(); }
function uncrop() { const it = get(crop.id); Object.assign(it, crop.f); delete it.crop; redraw(it.id); endCrop(); }

/* ---------- жесты ---------- */
const isTouch = e => e.pointerType === 'touch';
function pan(e, tap) {
  let px = e.clientX, py = e.clientY, vx = 0, vy = 0, t = e.timeStamp; fly++;
  stage.classList.add('panning');
  return {
    quiet: false, tap, move(e) {
      const dt = Math.max(1, e.timeStamp - t); vx = .7 * vx + .3 * (e.clientX - px) / dt; vy = .7 * vy + .3 * (e.clientY - py) / dt; t = e.timeStamp;
      cam.x += e.clientX - px; cam.y += e.clientY - py; px = e.clientX; py = e.clientY; moving(); paint();
    },
    up(e) {
      stage.classList.remove('panning');
      if (e.timeStamp - t > 60 || Math.hypot(vx, vy) < .25 || calm()) return;
      const id = ++fly; let l = performance.now();
      const glide = n => { if (id !== fly || !board) return; const d = Math.min(40, n - l); l = n; cam.x += vx * d; cam.y += vy * d; const k = .994 ** d; vx *= k; vy *= k; moving(); flush(); if (Math.hypot(vx, vy) > .03) requestAnimationFrame(glide); };
      requestAnimationFrame(glide);
    }, cancel() { stage.classList.remove('panning'); },
  };
}
/* Притяжение к соседям: края, середины и ровный отступ 24. Alt отключает. */
function snap(m, near) {
  const lim = 7 / cam.z, res = { dx: 0, dy: 0 };
  [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']].forEach(([p, s, q, t], ax) => {
    let best = lim, line = null, mate = null;
    const tryIt = (d, at, o) => { if (Math.abs(d) < best - .01) { best = Math.abs(d); res[ax ? 'dy' : 'dx'] = d; line = at; mate = o; } };
    for (const o of near) {
      const a = [o[p], o[p] + o[s]], c = [m[p], m[p] + m[s]];
      for (const t1 of a) for (const t2 of c) tryIt(t1 - t2, t1, o);
      tryIt(o[p] + o[s] / 2 - m[p] - m[s] / 2, o[p] + o[s] / 2, o);
      if (o[q] < m[q] + m[t] && o[q] + o[t] > m[q]) { tryIt(a[1] + 24 - c[0], null, o); tryIt(a[0] - 24 - c[1], null, o); }
    }
    const g = guides[ax]; g.hidden = line == null; if (line == null) return;
    const lo = Math.min(m[q], mate[q]), hi = Math.max(m[q] + m[t], mate[q] + mate[t]), L = line * cam.z + cam[p], S = lo * cam.z + cam[q], E = (hi - lo) * cam.z;
    g.style.cssText = ax ? `transform:translate(${S}px,${L}px);width:${E}px;height:1px` : `transform:translate(${L}px,${S}px);width:1px;height:${E}px`;
  });
  return res;
}
function drag(e) {
  const mv = movers(), { ids } = mv;
  const s = toWorld(e.clientX, e.clientY); let box0, near;
  return {
    quiet: true, start() {
      begin(ids);
      const solid = i => i && i.type !== 'arrow' && i.type !== 'stroke', v = view();
      box0 = union([...sel].map(get).filter(solid)); near = [...items.values()].filter(i => solid(i) && !ids.has(i.id) && hits(i, v)).map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h }));
    },
    move(e) {
      const p = toWorld(e.clientX, e.clientY); let dx = p.x - s.x, dy = p.y - s.y;
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? dy = 0 : dx = 0;
      if (box0 && !e.altKey && !e.ctrlKey) { const q = snap({ ...box0, x: box0.x + dx, y: box0.y + dy }, near); if (!e.shiftKey || dx) dx += q.dx; if (!e.shiftKey || dy) dy += q.dy; } else guides.forEach(g => { g.hidden = true; });
      mv.shift(dx, dy);
      for (const id of ids) { const i = get(id), el = els.get(id); if (el) place(i, el, get); else if (i.type !== 'arrow') redraw(id); }
      relink(ids); paint();
    }, up() { guides.forEach(g => { g.hidden = true; }); commit(); }, cancel() { guides.forEach(g => { g.hidden = true; }); rollback(); },
  };
}
function resize(e, k) {
  const it = one(), o = clone(it), s = toWorld(e.clientX, e.clientY), L = k.includes('w'), R = k.includes('e'), U = k.includes('n') && k !== 'e', D = k.includes('s') && k !== 'e';
  const corner = k.length === 2, f = it.type === 'image' ? (crop?.f ?? full(it)) : null, own = !crop;
  return {
    start() { if (own) begin([it.id]); },
    move(e) {
      const p = toWorld(e.clientX, e.clientY), dx = p.x - s.x, dy = p.y - s.y, el = els.get(it.id);
      if (it.type === 'image' && (crop || !corner)) { /* боковые ручки обрезают фото */
        let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h, m = 16;
        if (L) x1 = clamp(x1 + dx, f.x, x2 - m); if (R) x2 = clamp(x2 + dx, x1 + m, f.x + f.w);
        if (U) y1 = clamp(y1 + dy, f.y, y2 - m); if (D) y2 = clamp(y2 + dy, y1 + m, f.y + f.h);
        Object.assign(it, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }); setCrop(it, f);
      } else if (corner && ['image', 'stroke', 'text'].includes(it.type)) {
        const q = clamp(((o.w + (L ? -dx : dx)) * o.w + (o.h + (U ? -dy : dy)) * o.h) / (o.w * o.w + o.h * o.h), 24 / Math.max(o.w, o.h), 60);
        it.w = o.w * q; it.h = o.h * q; if (it.type === 'text') it.fs = clamp(Math.round(o.fs * q * 10) / 10, 8, 400);
        it.x = L ? o.x + o.w - it.w : o.x; it.y = U ? o.y + o.h - it.h : o.y;
      } else {
        const mw = it.type === 'table' ? 40 * it.cells[0].length : 80, mh = 48;
        if (L || R) { it.w = Math.max(mw, o.w + (L ? -dx : dx)); it.x = L ? o.x + o.w - it.w : o.x; }
        if (U || D) { const hh = Math.max(mh, o.h + (U ? -dy : dy)); if (it.type === 'note') it.bh = hh; it.h = hh; it.y = U ? o.y + o.h - hh : o.y; }
      }
      place(it, el, get); measure(it); if (it.type === 'note' && U) it.y = o.y + o.h - it.h, place(it, el, get);
      relink([it.id]); paint();
    }, up() { redraw(it.id); if (own) commit(); }, cancel() { if (own) rollback(); },
  };
}
const cropPan = e => {
  const it = get(crop.id), s = toWorld(e.clientX, e.clientY), f0 = { ...crop.f }, f = crop.f;
  return { move(e) { const p = toWorld(e.clientX, e.clientY); f.x = clamp(f0.x + p.x - s.x, it.x + it.w - f.w, it.x); f.y = clamp(f0.y + p.y - s.y, it.y + it.h - f.h, it.y); setCrop(it, f); crop.g.style.transform = `translate(${f.x}px,${f.y}px)`; place(it, els.get(it.id), get); }, up() {}, cancel() {} };
};
function rubber(e, done) {
  const s = { x: e.clientX, y: e.clientY }, r = e => ({ x: Math.min(s.x, e.clientX), y: Math.min(s.y, e.clientY), w: Math.abs(e.clientX - s.x), h: Math.abs(e.clientY - s.y) });
  const end = () => { marq.hidden = true; };
  const w = q => ({ ...toWorld(q.x, q.y), w: q.w / cam.z, h: q.h / cam.z });
  return { move(e) { const q = r(e); marq.hidden = false; marq.style.cssText = `transform:translate(${q.x}px,${q.y}px);width:${q.w}px;height:${q.h}px`; done(w(q), false); }, up(e) { end(); done(w(r(e)), true); }, cancel: end };
}
const marquee = e => { const keep = e.shiftKey ? [...sel] : []; return rubber(e, r => {
  const ids = new Set(keep); for (const i of items.values()) { const b = bounds(i, get); if (i.type === 'frame' ? b.x > r.x && b.y > r.y && b.x + b.w < r.x + r.w && b.y + b.h < r.y + r.h : hits(b, r)) ids.add(i.id); }
  if (ids.size !== sel.size || [...ids].some(i => !sel.has(i))) setSel(ids);
}); };
function drawing(e) {
  const p = toWorld(e.clientX, e.clientY), a = [p.x, p.y], sw = penSet.sw / Math.min(1.5, Math.max(cam.z, .25));
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('class', 'live'); path.setAttribute('class', 'line ink-' + penSet.color); path.setAttribute('stroke-width', sw * cam.z); svg.append(path); over.prepend(svg);
  const put = () => path.setAttribute('d', strokePath(a.map((v, i) => +(v * cam.z + (i % 2 ? cam.y : cam.x)).toFixed(1)))); put();
  return {
    now: true, move(e) { for (const c of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) { const q = toWorld(c.clientX, c.clientY); if (Math.hypot(q.x - a.at(-2), q.y - a.at(-1)) * cam.z > 1) a.push(q.x, q.y); } put(); },
    up() {
      svg.remove(); const s = simplify(a, .5 / cam.z), m = sw / 2 + 2; let x = Infinity, y = Infinity, X = -Infinity, Y = -Infinity;
      for (let i = 0; i < s.length; i += 2) { x = Math.min(x, s[i]); X = Math.max(X, s[i]); y = Math.min(y, s[i + 1]); Y = Math.max(Y, s[i + 1]); }
      x -= m; y -= m; const w = X - x + m, hh = Y - y + m;
      create('stroke', { x, y, w, h: hh, bw: w, bhh: hh, sw, color: penSet.color, pts: s.map((v, i) => +(v - (i % 2 ? y : x)).toFixed(1)) }); setSel([]);
    }, cancel() { svg.remove(); },
  };
}
function erasing(e) {
  let px = e.clientX, py = e.clientY;
  const wipe = (x, y) => { const el = document.elementFromPoint(x, y)?.closest?.('.it.stroke'); if (el) { const id = el.dataset.id; begin([id]); items.delete(id); unmount(id); } };
  wipe(px, py);
  return { now: true, move(e) { const n = Math.ceil(Math.hypot(e.clientX - px, e.clientY - py) / 5); for (let i = 1; i <= n; i++) wipe(px + (e.clientX - px) * i / n, py + (e.clientY - py) * i / n); px = e.clientX; py = e.clientY; }, up: commit, cancel: rollback };
}
const under = (x, y, not) => { for (const el of document.elementsFromPoint(x, y)) { const i = el.closest?.('.it'); const it = i && get(i.dataset.id); if (it && LINKS.has(it.type) && it.id !== not) return it; } return null; };
/* бросил у края заметки - линия закрепится за этой стороной, в середину - сторона выберется сама */
/* Режим связи: нажал плюс, линия тянется за курсором, нажал на заметку - связал. Мимо или Esc - отмена. */
let link = null;
function startLink(from, side) {
  endEdit(); if (!get(from.id)) return;
  const b = bounds(from, get), n = { e: [1, 0], w: [-1, 0], s: [0, 1], n: [0, -1] }[side], ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('class', 'live'); path.setAttribute('class', 'line ink-ink'); path.setAttribute('stroke-width', '2.2'); svg.append(path); over.prepend(svg);
  link = { id: from.id, side, svg, path, to: null, p: { x: b.x + b.w / 2 + n[0] * (b.w / 2 + 60), y: b.y + b.h / 2 + n[1] * (b.h / 2 + 60) } };
  stage.classList.add('linking'); toast('Нажми на заметку, с которой связать'); paint();
}
function aimLink(x, y) {
  const t = under(x, y, link.id); world.querySelector('.aim')?.classList.remove('aim'); if (t) els.get(t.id)?.classList.add('aim');
  link.to = t?.id ?? null; link.p = toWorld(x, y); paint();
}
function drawLink() {
  const g = arrowGeo({ a: { id: link.id, side: link.side }, b: link.to ? { id: link.to } : link.p }, get), X = v => (v * cam.z + cam.x).toFixed(1), Y = v => (v * cam.z + cam.y).toFixed(1);
  link.path.setAttribute('d', `M${X(g.x1)} ${Y(g.y1)}C${X(g.cx1)} ${Y(g.cy1)} ${X(g.cx2)} ${Y(g.cy2)} ${X(g.x2)} ${Y(g.y2)}`);
}
function endLink() { if (!link) return; link.svg.remove(); link = null; stage.classList.remove('linking'); world.querySelector('.aim')?.classList.remove('aim'); $('#toast').classList.remove('on'); paint(); }
function pickLink(x, y) {
  aimLink(x, y); const { id, side, to } = link; endLink(); if (!to || !get(id)) return;
  if ([...items.values()].some(i => i.type === 'arrow' && ((i.a.id === id && i.b.id === to) || (i.a.id === to && i.b.id === id)))) return toast('Эти заметки уже связаны');
  join({ id, side, x: 0, y: 0 }, { id: to, x: 0, y: 0 }); commit(); renderBar(); paint();
}
const sideAt = (r, p) => { const x = (p.x - r.x) / r.w, y = (p.y - r.y) / r.h, d = { w: x, e: 1 - x, n: y, s: 1 - y }, k = Object.keys(d).sort((a, b) => d[a] - d[b])[0]; return d[k] < .3 ? { side: k } : {}; };
function arrowing(e, exist, end = 'b', dot) {
  let it = exist; const p = toWorld(e.clientX, e.clientY), from = dot ? one() : !exist && under(e.clientX, e.clientY);
  return {
    quiet: !exist, start() {
      if (exist) begin([it.id]);
      else it = join(from ? { id: from.id, ...(dot ? { side: dot } : sideAt(from, p)), ...p } : p, p); if (!exist && !dot) it.head = true;
    },
    click() { if (dot) startLink(from, dot); },
    move(e) { const q = toWorld(e.clientX, e.clientY), t = under(e.clientX, e.clientY, it[end === 'a' ? 'b' : 'a'].id); it[end] = t ? { id: t.id, ...sideAt(t, q), ...q } : q; world.querySelector('.aim')?.classList.remove('aim'); if (t) els.get(t.id)?.classList.add('aim'); render(it, els.get(it.id), get); paint(); },
    up(e) {
      world.querySelector('.aim')?.classList.remove('aim');
      if (dot && !it.b.id) { rollback(); setSel([from.id]); return; } /* отпустил мимо заметки - ничего не создаём */
      commit(); setSel([dot ? from.id : it.id]); if (!exist && !dot) setTool('select');
    }, cancel() { world.querySelector('.aim')?.classList.remove('aim'); rollback(); },
  };
}
function pinch() {
  const [a, b] = [...pts.values()]; let d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; fly++;
  return { pinch: true, moved: true, move() {
    const [a, b] = [...pts.values()]; if (!b) return;
    const nd = Math.hypot(a.x - b.x, a.y - b.y), nx = (a.x + b.x) / 2, ny = (a.y + b.y) / 2;
    cam.x += nx - mx; cam.y += ny - my; zoomAt(nx, ny, cam.z * nd / (d || 1)); d = nd; mx = nx; my = ny;
  }, up() {}, cancel() {} };
}
function tap(e, id) {
  const now = e.timeStamp, twice = now - last.t < 380 && last.id === id && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 24;
  last = { t: twice ? 0 : now, id, x: e.clientX, y: e.clientY };
  if (!id) { if (twice) return add('note', toWorld(e.clientX, e.clientY)); return setSel([]); }
  const it = get(id), a = e.target.closest('a'), cb = e.target.closest('.cb');
  if (a) return open(a.href, '_blank', 'noopener');
  if (cb) { change(i => { const r = i.rows[+cb.dataset.i]; r.d = !r.d; }, [id]); last.t = 0; return; }
  if (e.shiftKey || (multi && isTouch(e))) { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); return setSel(s); }
  const was = sel.size === 1 && sel.has(id) && op?.was;
  if (!sel.has(id) || sel.size > 1) setSel([id]);
  if (twice || (was && isTouch(e))) { if (it.type === 'image') startCrop(id); else if (it.type === 'sheet') openSheet(it); else if (it.type === 'file') twice && download(it); else startEdit(id, e); }
}
stage.addEventListener('pointerdown', e => {
  if (!board) return; dock.classList.remove('open');
  if (document.activeElement?.closest?.('button')) document.activeElement.blur(); /* иначе Enter и пробел снова нажмут эту кнопку */
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (isTouch(e) && pts.size === 2) { op?.cancel?.(); try { stage.setPointerCapture(e.pointerId); } catch { /* палец уже поднят */ } op = pinch(); return; }
  if (pts.size > 1) return;
  const el = e.target.closest('.it'), id = el?.dataset.id;
  if (edit && id === edit.id) {
    const cb = e.target.closest('.cb');
    if (cb) { e.preventDefault(); cb.parentElement.classList.toggle('done'); edit.sync(); }
    else if (isTouch(e)) { op = Object.assign(pan(e), { pid: e.pointerId, S: { x: e.clientX, y: e.clientY }, moved: false }); return; } /* длинную заметку можно листать пальцем */
    pts.delete(e.pointerId); return;
  }
  const hd = e.target.closest('[data-h]')?.dataset.h;
  const lk = e.target.closest('[data-l]')?.dataset.l;
  if (e.button === 2) { pts.delete(e.pointerId); return; }
  if (edit) { endEdit(); if (id && !get(id)) return; }
  fly++; const was = id && sel.size === 1 && sel.has(id), S = { x: e.clientX, y: e.clientY };
  if (link && e.button !== 1) { op = pan(e); op.click = () => pickLink(S.x, S.y); }
  else if (e.button === 1 || space || tool === 'hand') op = pan(e);
  else if (lk && one()) op = arrowing(e, null, 'b', lk);
  else if (hd && one()) op = one().type === 'arrow' ? arrowing(e, one(), hd) : resize(e, hd);
  else if (crop) { if (id === crop.id) op = cropPan(e); else { endCrop(); op = pan(e, true); } }
  else if (tool === 'draw') { op = penSet.erase ? erasing(e) : drawing(e); if (sel.size) setSel([]); }
  else if (tool === 'arrow') op = arrowing(e);
  else if (tool !== 'select') { const t = tool; op = rubber(e, (r, end) => { if (end) { setTool('select'); t === 'sheet' ? addSheet(toWorld(S.x, S.y)) : add(t, r.w > 40 && r.h > 40 && t !== 'text' ? null : { x: r.x, y: r.y }, r); } }); op.place = t; }
  else if (id) { if (isTouch(e) && !sel.has(id)) op = pan(e, true); else { if (!sel.has(id) && !e.shiftKey) setSel([id]); op = sel.has(id) ? drag(e) : pan(e); op.tap = true; } }
  else { op = isTouch(e) ? pan(e, true) : marquee(e); op.tap = true; }
  Object.assign(op, { id, was, S, pid: e.pointerId, moved: !!op.now });
  try { stage.setPointerCapture(e.pointerId); } catch { /* палец уже поднят */ }
  op.target = e.target; paint();
});
stage.addEventListener('pointermove', e => {
  const p = pts.get(e.pointerId); if (p) { p.x = e.clientX; p.y = e.clientY; }
  if (link && !op && !isTouch(e)) aimLink(e.clientX, e.clientY);
  if (!op || (!op.pinch && e.pointerId !== op.pid)) return;
  if (!op.moved) { if (Math.hypot(e.clientX - op.S.x, e.clientY - op.S.y) < (isTouch(e) ? 9 : 4)) return; op.moved = true; op.start?.(); }
  op.move(e);
});
function up(e) {
  pts.delete(e.pointerId);
  if (!op) return;
  if (op.pinch) { if (pts.size < 2) op = null; paint(); return; }
  if (e.pointerId !== op.pid) return;
  const o = op;
  if (e.type === 'pointercancel') { op = null; if (o.moved) o.cancel?.(); stage.classList.remove('panning'); paint(); return; }
  if (o.moved) { op = null; o.up(e); }
  else {
    o.cancel && !T && stage.classList.remove('panning');
    if (o.click) { op = null; stage.classList.remove('panning'); o.click(); }
    else if (o.place) { op = null; setTool('select'); const at = toWorld(e.clientX, e.clientY); o.place === 'sheet' ? addSheet(at) : add(o.place, at); }
    else if (o.tap) tap({ timeStamp: e.timeStamp, clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, pointerType: e.pointerType, target: o.target }, o.id);
    op = null;
  }
  paint();
}
stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
stage.addEventListener('mousedown', e => { if (e.button === 1 || !(edit && edit.el.contains(e.target))) e.preventDefault(); });
stage.addEventListener('click', e => { if (e.target.closest('a')) e.preventDefault(); });
stage.addEventListener('contextmenu', e => { if (!edit) e.preventDefault(); });
stage.addEventListener('dragstart', e => e.preventDefault());
stage.addEventListener('wheel', e => {
  e.preventDefault(); fly++; const u = e.deltaMode === 1 ? 32 : 1;
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, cam.z * Math.exp(-clamp(e.deltaY * u, -100, 100) * (Math.abs(e.deltaY) < 40 ? .01 : .0022)));
  else { cam.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * u; cam.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * u; moving(); paint(); }
}, { passive: false });
document.addEventListener('gesturestart', e => e.preventDefault());
/* браузер не должен сам прокручивать лист за курсором: переводим это в сдвиг камеры */
stage.addEventListener('scroll', () => { if (stage.scrollTop || stage.scrollLeft) { cam.x -= stage.scrollLeft; cam.y -= stage.scrollTop; stage.scrollTop = stage.scrollLeft = 0; paint(); } });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (board && e.dataTransfer.files.length) addFiles([...e.dataTransfer.files], toWorld(e.clientX, e.clientY)); });

/* ---------- клавиши и буфер ---------- */
const busy = () => !board || document.querySelector('dialog[open],.menu') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
const KEYS = { KeyV: 'select', KeyH: 'hand', KeyN: 'note', KeyT: 'text', KeyL: 'list', KeyP: 'draw', KeyF: 'frame', KeyA: 'arrow', KeyG: 'table' };
addEventListener('keydown', e => {
  if (busy()) return;
  if (edit) { if (e.key === 'Escape') { e.preventDefault(); endEdit(); } else if (edit.key) edit.key(e); if (e.key === 'Tab') e.preventDefault(); if (get(edit?.id)?.type === 'frame' && e.key === 'Enter') { e.preventDefault(); endEdit(); } return; }
  const mod = e.ctrlKey || e.metaKey, c = e.code, on = fn => { e.preventDefault(); fn(); };
  if (c === 'Space' && !e.target.closest('button')) { e.preventDefault(); space = true; stage.classList.add('grab'); return; }
  if (mod) {
    if (c === 'KeyZ') on(e.shiftKey ? redo : undo); else if (c === 'KeyY') on(redo);
    else if (c === 'KeyA') on(() => setSel(items.keys())); else if (c === 'KeyD') on(duplicate); else if (c === 'KeyB' && [...sel].every(i => ['note', 'text'].includes(get(i).type))) on(() => format('bold'));
    else if (c === 'Digit0') on(() => zoomAt(innerWidth / 2, innerHeight / 2, 1)); else if (c === 'Equal') on(() => zoomAt(innerWidth / 2, innerHeight / 2, cam.z * 1.25)); else if (c === 'Minus') on(() => zoomAt(innerWidth / 2, innerHeight / 2, cam.z / 1.25));
    return;
  }
  if (e.altKey) return;
  if (e.key === 'Delete' || e.key === 'Backspace') on(remove);
  else if (e.key === 'Escape') { if (link) endLink(); else if (crop) endCrop(); else if (sel.size) setSel([]); else setTool('select'); }
  else if (e.key === 'Enter' && !e.target.closest('button')) { if (crop) on(endCrop); else if (one()) on(() => one().type === 'sheet' ? openSheet(one()) : startEdit(one().id)); }
  else if (e.key === 'Tab' && one() && LINKS.has(one().type) && document.activeElement === document.body) on(() => grow(one(), e.shiftKey ? 's' : 'e'));
  else if (e.key.startsWith('Arrow') && sel.size) on(() => { const d = e.shiftKey ? 24 : 4, x = { ArrowLeft: -d, ArrowRight: d }[e.key] || 0, y = { ArrowUp: -d, ArrowDown: d }[e.key] || 0; endCrop(); const mv = movers(); begin(mv.ids); mv.shift(x, y); mv.ids.forEach(redraw); relink(mv.ids); commit('nudge:' + [...sel].join()); paint(); });
  else if (e.shiftKey && c === 'Digit1') on(() => fit()); else if (KEYS[c]) on(() => setTool(KEYS[c]));
});
addEventListener('keyup', e => { if (e.code === 'Space') { space = false; stage.classList.remove('grab'); } });
addEventListener('blur', () => { space = false; stage.classList.remove('grab'); });
const copy = cut => e => {
  if (busy() || edit || !sel.size) return; e.preventDefault();
  e.clipboardData.setData('text/plain', [...sel].map(i => textOf(get(i))).filter(Boolean).join('\n\n'));
  e.clipboardData.setData('application/x-polotno', JSON.stringify(snapshot())); if (cut) remove();
};
addEventListener('copy', copy(false)); addEventListener('cut', copy(true));
addEventListener('paste', e => {
  if (busy()) return; const d = e.clipboardData, files = [...d.files];
  if (edit) { if (files.length) { e.preventDefault(); endEdit(); addFiles(files); return; } e.preventDefault(); const l = d.getData('text/plain').split(/\r?\n/).filter(x => x.trim()); if (edit.lines && l.length > 1) edit.lines(l); else document.execCommand('insertText', false, d.getData('text/plain')); return; }
  e.preventDefault();
  const own = d.getData('application/x-polotno'), c = center(), raw = d.getData('text/plain').replace(/(\r?\n)+$/, ''), t = raw.trim();
  if (own) { const l = clean(JSON.parse(own)), b = union(l.map(i => i.type === 'arrow' ? { x: i.a.x, y: i.a.y, w: 0, h: 0 } : i)), s = freeSpot([...items.values()], b.w, b.h, c.x, c.y); return paste(l, s.x - b.x, s.y - b.y); }
  if (t && !(files.length && /^\S+$/.test(t))) {
    const at = (p) => ({ ...p, ...(s => ({ x: s.x, y: s.y }))(freeSpot([...items.values()], p.w, p.h, c.x, c.y)) });
    const rows = raw.split(/\r?\n/).map(r => r.split('\t')), n = Math.max(...rows.map(r => r.length)); /* таблица из Excel */
    if (n > 1 && n <= 40 && rows.length <= 300 && rows.every(r => r.length > 1)) create('table', at({ ...make.table(), w: n * 130, cells: rows.map(r => Array.from({ length: n }, (_, i) => r[i] ?? '')) }));
    else create('note', at({ ...make.note(), color: noteColor, w: t.length > 400 ? 360 : 240, html: textToHtml(t) }));
  } else if (files.length) addFiles(files);
});
/* лист, на котором прямо сейчас что-то пишут или двигают */
export const working = () => board && (edit || crop || T || waiting.size || op && !op.pinch) ? board.id : null;
/* Какие заметки сейчас в руках у человека: их облако не трогает, пока он не отпустит */
export function held(id) {
  if (!board) return false;
  if (op && !op.pinch && (sel.has(id) || op.now)) return true;
  return edit?.id === id || crop?.id === id || !!T?.has(id) || waiting.has(id);
}
/* Правки с другого устройства: recs уже лежат на диске, здесь обновляем только экран */
export function absorb(recs) {
  if (!board) return; const ids = [];
  for (const r of recs) {
    if (held(r.id)) continue; const here = r.board === board.id && !r.del && !(r.type === 'text' && !r.html);
    if (here) items.set(r.id, clone(r)); else if (items.has(r.id)) { items.delete(r.id); sel.delete(r.id); } else continue;
    ids.push(r.id); redraw(r.id);
  }
  if (!ids.length) return; forget(ids); relink(ids); renderBar(); history(); paint();
}
/* отмена не должна затирать то, что пришло с другого устройства */
function forget(ids) { const s = new Set(ids), trim = l => l.map(c => Object.assign(c.filter(x => !s.has(x.id)), { tag: c.tag, t: c.t })).filter(c => c.length); undoS = trim(undoS); redoS = trim(redoS); }
export const sheetsChanged = () => { for (const i of items.values()) if (i.type === 'sheet' && els.has(i.id)) fillSheet(i, els.get(i.id)); };
export const mediaArrived = id => { for (const i of items.values()) if (i.blob === id && els.has(i.id)) redraw(i.id); };
/* проверка чужих данных: резервная копия, буфер обмена, облако */
export function clean(list) {
  const n = (v, d) => Number.isFinite(+v) ? +v : d;
  return (Array.isArray(list) ? list : []).filter(i => i && typeof i.id === 'string' && NAMES[i.type]).map(i => {
    i = { ...i, x: n(i.x, 0), y: n(i.y, 0), w: Math.max(1, n(i.w, 200)), h: Math.max(1, n(i.h, 100)), z: n(i.z, 1), color: /^[a-z]+$/.test(i.color) ? i.color : 'paper' };
    for (const k of ['title', 'name']) if (k in i) i[k] = String(i[k] ?? ''); if (i.type === 'list') i.title ??= '';
    if ('html' in i) i.html = sanitize(i.html); if (i.type === 'note') i.bh = n(i.bh, 100); if ('fs' in i) i.fs = n(i.fs, 16);
    if (i.type === 'list') i.rows = (Array.isArray(i.rows) ? i.rows : []).map(r => ({ t: String(r?.t ?? ''), d: !!r?.d }));
    if (i.type === 'table') { i.cells = (Array.isArray(i.cells) && i.cells.length ? i.cells : [['']]).map(r => (Array.isArray(r) ? r : ['']).map(String)); }
    if (i.type === 'stroke') { i.pts = (Array.isArray(i.pts) ? i.pts : []).map(Number).filter(Number.isFinite); i.sw = n(i.sw, 4); i.bw = n(i.bw, i.w); i.bhh = n(i.bhh, i.h); if (i.pts.length < 2) return null; }
    if (i.type === 'sheet' && typeof i.ref !== 'string') return null;
    if (i.type === 'arrow') { for (const k of ['a', 'b']) i[k] = { ...(typeof i[k]?.id === 'string' ? { id: i[k].id } : {}), ...(/^[nsew]$/.test(i[k]?.side) ? { side: i[k].side } : {}), x: n(i[k]?.x, 0), y: n(i[k]?.y, 0) }; }
    return i;
  }).filter(Boolean);
}

/* ---------- панель инструментов ---------- */
const TOOLS = [['select', 'Выбор (V)'], ['hand', 'Двигать лист (H или пробел)', 'pc'], ['note', 'Стикер (N)'], ['text', 'Текст (T)'], ['list', 'Список (L)'], ['image', 'Фото'], ['draw', 'Рисовать (P)'], ['table', 'Таблица (G)', 'x'], ['arrow', 'Стрелка (A)', 'x'], ['frame', 'Рамка (F)', 'x'], ['sheet', 'Лист внутри листа', 'x'], ['file', 'Файл', 'x']];
function setTool(t) {
  endLink();
  if (t === 'select') endEdit(); if (t === 'image') return pick('image/*'); if (t === 'file') return pick('');
  endCrop(); if (t !== 'select') { endEdit(); if (sel.size) setSel([]); }
  tool = t; stage.dataset.tool = t; pen.classList.toggle('on', t === 'draw'); pen.inert = t !== 'draw';
  dock.querySelectorAll('[data-t]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.t === t)));
}
function dockColor() { dock.querySelector('.chip').className = 'chip c-' + noteColor; }
for (const [t, label, cls] of TOOLS) {
  const b = btn(t === 'note' ? 'select' : t, label, () => {
    dock.classList.remove('open');
    /* на телефоне элемент сразу ложится на лист, без второго нажатия */
    if (coarse() && t === 'sheet') { setTool('select'); addSheet(); } else if (coarse() && make[t]) { setTool('select'); add(t); } else setTool(tool === t ? 'select' : t);
  }, cls); b.dataset.t = t; if (t === 'note') b.innerHTML = `<span class="chip"></span>`; dock.append(b);
}
dock.append(btn('plus', 'Ещё', () => dock.classList.toggle('open'), 'extra')); dockColor();
function penUI() {
  pen.replaceChildren(...Object.entries(INKS).map(([k, n]) => h('button', { type: 'button', class: 'sw ink-' + k, title: n, 'aria-label': n, 'aria-pressed': String(!penSet.erase && penSet.color === k), onclick: () => { penSet.color = k; penSet.erase = false; penUI(); } })),
    ...[[2.5, 'Тонкая линия'], [5, 'Средняя линия'], [12, 'Толстая линия']].map(([w, n]) => { const b = h('button', { type: 'button', class: 'ib pw', title: n, 'aria-label': n, 'aria-pressed': String(!penSet.erase && penSet.sw === w), onclick: () => { penSet.sw = w; penSet.erase = false; penUI(); } }, h('i')); b.firstChild.style.height = Math.max(2, w * .8) + 'px'; return b; }),
    (() => { const b = btn('erase', 'Ластик для рисунков', () => { penSet.erase = !penSet.erase; penUI(); }); b.setAttribute('aria-pressed', String(penSet.erase)); return b; })());
}
penSet.sw = 5; penUI();
for (const p of [bar, dock, pen, $('#left'), $('#right'), $('#zooms')]) p.addEventListener('mousedown', e => e.preventDefault()); /* не терять курсор в тексте */
$('#zoom').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, 1);
$('#zin').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, cam.z * 1.3);
$('#zout').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, cam.z / 1.3);

/* ---------- открыть и закрыть лист ---------- */
export async function openBoard(b) {
  await closeBoard();
  const list = await db.itemsOf(b.id);
  board = b; items = new Map(list.filter(i => !(i.type === 'text' && !i.html)).map(i => [i.id, i])); undoS = []; redoS = []; culled = null; far = null;
  let c; try { c = JSON.parse(localStorage['cam:' + b.id]); } catch { /* первый раз */ }
  setTool('select'); history();
  if (c && c.z > 0 && Number.isFinite(c.x + c.y)) { cam = c; } else fit(true);
  cull(true); flush();
}
export async function closeBoard() {
  if (!board) return; endLink(); endEdit(); endCrop(); op?.cancel?.(); op = null; pts.clear(); fly++; saveCam(); clearTimeout(still);
  sel.clear(); multi = false; target = null; renderBar(); bar.classList.remove('on'); board = null; items = new Map(); els.clear(); world.replaceChildren(); many.replaceChildren(); boxEl.hidden = true;
}
const keep = () => { if (edit) { edit.read(); persist(editIds()); } else save(); saveCam(); };
addEventListener('pagehide', keep); document.addEventListener('visibilitychange', () => document.hidden && keep());
addEventListener('resize', () => { culled = null; paint(); });
/* правки из соседней вкладки */
chan?.addEventListener('message', async e => {
  if (!e.data.ids || !board || e.data.board !== board.id) return; const b = board;
  for (const id of e.data.ids) { let it = await db.get('items', id); if (board !== b) return; if (it && it.board !== b.id) it = null; if (e.data.far && held(id) && edit?.id !== id) continue; if (edit?.id === id) { if (it && !it.del) edit.clash = it; continue; } it && !it.del ? items.set(id, it) : (items.delete(id), sel.delete(id)); redraw(id); }
  if (e.data.far) forget(e.data.ids); relink(e.data.ids); renderBar(); history(); paint();
});
