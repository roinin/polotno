import * as db from './db.js';
import { $, h, uid, btn, icon, toast, plural, textToHtml, clone, esc } from './util.js';
import { textOf, bounds, arrowGeo, union, freeSpot, make, NAMES, strokePath } from './items.js';
import { media } from './media.js';
import { clean, current } from './board.js';

export const INBOX = 'inbox';
const home = $('#home'), grid = $('#grid');

/* ---------- обложка: живая миниатюра листа ---------- */
export async function cover(cv, list) {
  const W = cv.clientWidth, H = cv.clientHeight, dpr = Math.min(2, devicePixelRatio); if (!W) return;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'), m = new Map(list.map(i => [i.id, i])), get = id => m.get(id), css = getComputedStyle(cv), v = n => css.getPropertyValue(n).trim();
  const r = union(list.map(i => bounds(i, get))); if (!r) return;
  const k = Math.min((W - 28) / r.w, (H - 28) / r.h, .45);
  g.setTransform(dpr * k, 0, 0, dpr * k, dpr * ((W - r.w * k) / 2 - r.x * k), dpr * ((H - r.h * k) / 2 - r.y * k));
  const round = (i, c) => { g.fillStyle = c; g.beginPath(); g.roundRect(i.x, i.y, i.w, i.h, 6); g.fill(); };
  const order = [...list].sort((a, b) => (a.type === 'frame' ? a.z - 1e6 : a.z) - (b.type === 'frame' ? b.z - 1e6 : b.z));
  const pics = new Map();
  await Promise.all(order.filter(i => i.type === 'image').slice(-12).map(async i => {
    try { const b = await media(i.blob); if (!b) return; const im = new Image(); im.src = b.prev || b.full; await im.decode(); pics.set(i.id, im); } catch { /* останется серый прямоугольник */ }
  }));
  for (const i of order) {
    if (i.type === 'stroke' || i.type === 'arrow') {
      g.strokeStyle = v('--ink-' + i.color) || v('--fg'); g.lineCap = g.lineJoin = 'round';
      if (i.type === 'stroke') { g.save(); g.translate(i.x, i.y); g.scale(i.w / i.bw, i.h / i.bhh); g.lineWidth = Math.max(i.sw, 1 / k); g.stroke(new Path2D(strokePath(i.pts))); g.restore(); }
      else { const e = arrowGeo(i, get); g.lineWidth = Math.max(2.2, 1.2 / k); g.beginPath(); g.moveTo(e.x1, e.y1); g.bezierCurveTo(e.cx1, e.cy1, e.cx2, e.cy2, e.x2, e.y2); g.stroke(); }
      continue;
    }
    if (i.type === 'frame') { round(i, v('--frame')); continue; }
    const im = pics.get(i.id);
    if (im) { const c = i.crop || { x: 0, y: 0, w: 1, h: 1 }, w = im.naturalWidth, hh = im.naturalHeight; g.drawImage(im, c.x * w, c.y * hh, c.w * w, c.h * hh, i.x, i.y, i.w, i.h); continue; }
    if (i.type !== 'text') round(i, i.type === 'image' ? v('--line') : v('--c-' + (i.color || 'paper')));
    g.save(); g.beginPath(); g.rect(i.x, i.y, i.w, i.h); g.clip();
    const fs = i.fs || 16, colored = i.color && i.color !== 'paper'; g.fillStyle = colored ? v('--on-note') : v('--fg'); g.globalAlpha = .75;
    if (fs * k > 5) { g.font = `600 ${fs}px ${css.fontFamily}`; textOf(i).split('\n').slice(0, 12).forEach((t, n) => g.fillText(t.slice(0, 80), i.x + (i.type === 'text' ? 0 : 14), i.y + fs * 1.4 * (n + 1))); }
    else textOf(i).split('\n').slice(0, 14).forEach((t, n) => t && g.fillRect(i.x + (i.type === 'text' ? 0 : 14), i.y + fs * 1.4 * n + fs * .8, Math.min(i.w - 28, t.length * fs * .5), Math.max(fs * .32, .8 / k)));
    g.restore();
  }
}
const ago = t => { const d = new Date(t), n = new Date(), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), k = Math.round((day(n) - day(d)) / 864e5); return k === 0 ? 'сегодня' : k === 1 ? 'вчера' : d.toLocaleDateString('ru', { day: 'numeric', month: 'short', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' }); };

/* Какие листы лежат внутри других: карточка листа есть на живом листе.
   Лист без карточки (или замкнутый сам на себя) всегда остаётся на главной - потеряться он не может. */
export async function tree() {
  const bs = await db.boards(), live = new Set(bs.map(b => b.id)), items = (await db.all('items')).filter(i => !i.del && live.has(i.board));
  const kids = new Map(), parent = new Map();
  for (const i of items) if (i.type === 'sheet' && live.has(i.ref) && i.ref !== i.board) { (kids.get(i.board) ?? kids.set(i.board, []).get(i.board)).push(i.ref); if (!parent.has(i.ref)) parent.set(i.ref, i.board); }
  const seen = new Set(), walk = id => { if (!seen.has(id)) { seen.add(id); (kids.get(id) || []).forEach(walk); } }, top = [];
  for (const b of bs) if (b.id === INBOX || !parent.has(b.id)) { top.push(b); walk(b.id); }
  for (const b of bs) if (!seen.has(b.id)) { top.push(b); walk(b.id); }
  top.sort((a, b) => (b.id === INBOX) - (a.id === INBOX));
  return { bs, items, top, parent };
}
let turn = 0;
export async function renderHome() {
  const me = ++turn, t = await tree(), bs = t.top, by = new Map(bs.map(b => [b.id, []]));
  for (const i of t.items) by.get(i.board)?.push(i);
  if (me !== turn) return;
  const cards = bs.map(b => {
    const list = by.get(b.id), cv = h('canvas', { 'aria-hidden': 'true' });
    const open = h('a', { class: 'cover', href: '#' + b.id, 'aria-label': 'Открыть лист «' + b.name + '»', onclick: () => { open.style.viewTransitionName = 'sheet'; } }, cv, !list.length && h('span', {}, 'Пустой лист'));
    return h('article', { class: 'card', 'data-b': b.id }, open, h('div', { class: 'meta' }, h('div', { class: 'tap', onclick: () => open.click() }, h('h2', {}, b.name), h('p', {}, (list.length ? plural(list.filter(i => i.type !== 'arrow').length, 'заметка', 'заметки', 'заметок') : 'пока пусто') + ', ' + ago(b.upd))), b.id !== INBOX && btn('more', 'Действия с листом «' + b.name + '»', e => menu(e.currentTarget, [['Переименовать', () => rename(b)], ['Удалить лист', () => removeBoard(b)]]))));
  });
  grid.replaceChildren(...cards, h('button', { type: 'button', class: 'new', onclick: () => rename(null) }, h('span', { html: icon('plus') }), 'Новый лист'));
  $('#none').hidden = bs.length > 0;
  cards.forEach((c, i) => cover(c.querySelector('canvas'), by.get(bs[i].id)).catch(console.error));
}

export function menu(at, list) {
  $('.menu')?.remove();
  const r = at.getBoundingClientRect(), m = h('div', { class: 'menu', role: 'menu' }, list.map(([n, f]) => h('button', { type: 'button', role: 'menuitem', onclick: () => { m.remove(); f(); } }, n)));
  document.body.append(m);
  m.style.left = Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth)) + 'px'; m.style.top = (r.bottom + m.offsetHeight + 12 > innerHeight ? r.top - m.offsetHeight - 6 : r.bottom + 6) + 'px';
  m.firstChild.focus();
  const off = e => { if (e.type === 'keydown' ? e.key === 'Escape' : !m.contains(e.target)) { m.remove(); removeEventListener('pointerdown', off, true); removeEventListener('keydown', off, true); if (e.type === 'keydown') at.focus(); } };
  addEventListener('pointerdown', off, true); addEventListener('keydown', off, true);
}
/* Лист внутри листа: новый или один из готовых */
export async function askSheet(cur) {
  const d = $('#dsheet'), f = d.querySelector('form'), s = f.elements.ref, bs = (await db.boards()).filter(b => b.id !== cur && b.id !== INBOX);
  s.replaceChildren(h('option', { value: '' }, 'Новый лист'), ...bs.map(b => h('option', { value: b.id }, b.name)));
  s.parentElement.hidden = !bs.length; f.elements.name.value = ''; f.elements.name.hidden = false; s.onchange = () => { f.elements.name.hidden = !!s.value; };
  d.showModal(); f.elements.name.focus();
  return new Promise(ok => {
    let res = null; d.onclose = () => ok(res);
    f.onsubmit = async e => {
      e.preventDefault(); const old = bs.find(b => b.id === s.value), name = f.elements.name.value.trim();
      if (!old && !name) return f.elements.name.focus();
      if (!d.open) return; res = old || { id: uid(), name, upd: Date.now(), created: Date.now() }; if (!old) await db.write('boards', [res]); d.close(); ok(res);
    };
  });
}
export function rename(b, done) {
  const d = $('#dname'), f = d.querySelector('form'), i = f.elements.name;
  d.querySelector('h2').textContent = b ? 'Название листа' : 'Новый лист'; f.querySelector('.go').textContent = b ? 'Сохранить' : 'Создать';
  i.value = b?.name || ''; d.showModal(); i.select();
  f.onsubmit = async e => {
    e.preventDefault(); const name = i.value.trim(); if (!d.open) return; if (!name) return i.focus(); d.close();
    if (b) { const now = Date.now(), was = await db.get('boards', b.id); Object.assign(b, { name, upd: now, nameUpd: now }); await db.write('boards', [{ ...was, name, upd: now, nameUpd: now }]); done ? done() : renderHome(); }
    else { const n = { id: uid(), name, upd: Date.now(), created: Date.now() }; await db.write('boards', [n]); navigator.storage?.persist?.(); location.hash = n.id; }
  };
}
async function removeBoard(b) {
  await db.write('boards', [{ ...b, del: 1, upd: Date.now() }]); await renderHome();
  toast('Лист «' + b.name + '» удалён', 'Вернуть', async () => { await db.write('boards', [{ ...b, upd: Date.now() }]); renderHome(); });
}

/* ---------- быстрая запись ---------- */
export async function quick() {
  const d = $('#dquick'), f = d.querySelector('form'), have = await db.boards(), inbox = have.find(b => b.id === INBOX) || { id: INBOX, name: 'Входящие', created: Date.now() };
  const bs = [inbox, ...have.filter(b => b.id !== INBOX)];
  f.elements.board.replaceChildren(...bs.map(b => h('option', { value: b.id }, b.name)));
  d.showModal(); f.elements.text.focus(); let busy = false;
  f.onsubmit = async e => {
    e.preventDefault(); if (busy) return; const t = f.elements.text.value.trim(); if (!t) return f.elements.text.focus();
    busy = true; const b = bs.find(x => x.id === f.elements.board.value);
    const list = await db.itemsOf(b.id), r = union(list.filter(i => i.type !== 'arrow')), n = make.note();
    n.h = n.bh = Math.max(110, 40 + 23 * t.split('\n').reduce((s, l) => s + Math.ceil((l.length || 1) / 26), 0));
    const p = r ? freeSpot(list, n.w, n.h, r.x + n.w / 2, r.y + r.h + n.h / 2 + 24) : { x: 0, y: 0 }, now = Date.now();
    const it = { ...n, id: uid(), board: b.id, type: 'note', x: p.x, y: p.y, z: Math.max(0, ...list.map(i => i.z)) + 1, color: localStorage.noteColor || 'paper', html: textToHtml(t), upd: now };
    try { const old = await db.get('boards', b.id); await db.writeAll({ items: [it], boards: [{ ...b, ...(old && !old.del ? old : {}), upd: now }] }); db.tell([it]); } catch { busy = false; return toast('Не удалось сохранить: на устройстве нет места'); }
    f.elements.text.value = ''; d.close(); renderHome();
    toast('Записано на лист «' + b.name + '»', 'Показать', () => { sessionStorage.show = it.id; location.hash = b.id; });
  };
}

/* ---------- поиск по всем листам ---------- */
export async function search(go) {
  const d = $('#dsearch'), inp = d.querySelector('input'), out = d.querySelector('.res');
  const bs = await db.boards(), names = new Map(bs.map(b => [b.id, b.name])), cur = current()?.id;
  const idx = (await db.all('items')).filter(i => !i.del && i.type !== 'sheet' && names.has(i.board)).map(i => { const t = textOf(i); return { i, t, l: norm(t) }; }).filter(x => x.t);
  const show = () => {
    const words = norm(inp.value).split(/\s+/).filter(Boolean); out.replaceChildren();
    if (!words.length) return;
    const sheets = bs.filter(b => words.every(w => norm(b.name).includes(w))).map(b => h('a', { href: '#' + b.id, onclick: () => d.close() }, h('b', { html: mark(b.name, words) }), h('small', {}, 'Лист')));
    const res = idx.filter(x => words.every(w => x.l.includes(w))).sort((a, b) => (b.i.board === cur) - (a.i.board === cur) || b.i.upd - a.i.upd);
    out.append(...sheets, ...res.slice(0, 80).map(({ i, t, l }) => {
      const p = Math.max(0, l.indexOf(words[0]) - 30), s = (p ? '…' : '') + t.slice(p, p + 150).replace(/\s+/g, ' ');
      return h('a', { href: '#' + i.board, onclick: e => { e.preventDefault(); d.close(); go(i.board, i.id); } }, h('span', { html: mark(s, words) }), h('small', {}, names.get(i.board) + ' · ' + NAMES[i.type].toLowerCase()));
    }));
    if (!out.childElementCount) out.append(h('p', {}, 'Ничего не нашлось. Попробуй другое слово или его часть.'));
  };
  inp.oninput = show; d.onkeydown = e => { const a = [...out.querySelectorAll('a')], k = a.indexOf(document.activeElement); if (e.key === 'Enter' && e.target === inp) { e.preventDefault(); a[0]?.click(); } if (e.key === 'ArrowDown') { e.preventDefault(); a[k + 1]?.focus(); } if (e.key === 'ArrowUp') { e.preventDefault(); (a[k - 1] || inp).focus(); } };
  d.showModal(); inp.select(); show();
}
const norm = s => s.toLowerCase().replace(/ё/g, 'е');
function mark(s, words) {
  const l = norm(s), on = new Uint8Array(s.length);
  for (const w of words) for (let p = l.indexOf(w); p >= 0; p = l.indexOf(w, p + w.length)) on.fill(1, p, p + w.length);
  let r = ''; for (let i = 0; i < s.length; i++) { if (on[i] && !on[i - 1]) r += '<mark>'; r += esc(s[i]); if (on[i] && !on[i + 1]) r += '</mark>'; } return r;
}

/* ---------- резервная копия ---------- */
const b64 = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(b); });
const unb64 = async s => { const [m, d] = [/^data:([^;,]*)/.exec(s)?.[1] || '', s.slice(s.indexOf(',') + 1)], a = atob(d), u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a.charCodeAt(i); return new Blob([u], { type: m }); };
export const backup = () => pack().catch(e => { console.error(e); toast('Не удалось собрать копию. Закрой лишние вкладки и попробуй ещё раз'); });
async function pack() {
  toast('Собираю копию…');
  const live = new Set((await db.boards()).map(b => b.id)), items = (await db.all('items')).filter(i => !i.del && live.has(i.board)), used = new Set(items.map(i => i.blob)), parts = [`{"app":"polotno","v":1,"boards":${JSON.stringify(await db.boards())},"items":${JSON.stringify(items)},"blobs":[`]; let n = 0;
  for (const b of await db.all('blobs')) if (used.has(b.id)) parts.push((n++ ? ',' : '') + JSON.stringify({ ...b, full: await b64(b.full), prev: b.prev ? await b64(b.prev) : null }));
  parts.push(']}');
  const u = URL.createObjectURL(new Blob(parts, { type: 'application/json' }));
  h('a', { href: u, download: `Полотно ${new Date().toLocaleDateString('sv')}.json` }).click(); setTimeout(() => URL.revokeObjectURL(u), 6e4);
}
export function restore() {
  const i = h('input', { type: 'file', accept: '.json,application/json' });
  i.onchange = async () => {
    try {
      const d = JSON.parse(await i.files[0].text()); if (d.app !== 'polotno') throw new Error('чужой файл');
      const newer = async (s, l) => { const have = new Map((await db.all(s)).map(x => [x.id, x])); return l.filter(x => { const o = have.get(x.id); return !o || o.del || (x.upd || 0) > o.upd; }).map(x => ({ ...x, upd: have.get(x.id)?.del ? Date.now() : +x.upd || Date.now() })); };
      const bs = d.boards.filter(b => typeof b?.id === 'string' && /^[a-z0-9]+$/.test(b.id)).map(b => ({ id: b.id, name: String(b.name).slice(0, 80), upd: +b.upd || Date.now(), created: +b.created || Date.now() }));
      const blobs = []; for (const b of d.blobs) blobs.push({ ...b, full: await unb64(b.full), prev: b.prev ? await unb64(b.prev) : null });
      const ids = new Set(bs.map(b => b.id)); await db.writeAll({ blobs, items: await newer('items', clean(d.items).filter(i => ids.has(i.board))), boards: await newer('boards', bs) });
      renderHome(); toast('Копия загружена: ' + plural(bs.length, 'лист', 'листа', 'листов'));
    } catch (e) { console.error(e); toast('Не получилось открыть: это не копия из «Полотна» или файл повреждён'); }
  };
  i.click();
}
