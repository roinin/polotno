import * as db from './db.js';
import { uid } from './util.js';
const cache = new Map();
const PREV = 520, MAX = 2600;

async function scaled(bmp, max, type) {
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(ok => c.toBlob(ok, type, .88));
}
const load = blob => new Promise((ok, no) => {
  const u = URL.createObjectURL(blob), i = new Image();
  i.onload = () => { URL.revokeObjectURL(u); ok(i); }; i.onerror = () => { URL.revokeObjectURL(u); no(new Error('not an image')); };
  i.src = u;
});
/* Большие фото сжимаем, плюс храним маленькую копию: издалека показывается она. */
export async function store(file) {
  const rec = { id: uid(), full: file, prev: null, name: file.name || 'Фото', type: file.type, size: file.size, created: Date.now() };
  if (file.type.startsWith('image/')) {
    try {
      const img = await load(file);
      const w = img.naturalWidth || 400, hh = img.naturalHeight || 300, src = { width: w, height: hh };
      const draw = async (m, t) => scaled(await createImageBitmap(img, { resizeWidth: w, resizeHeight: hh }).catch(() => Object.assign(img, src)), m, t);
      const alpha = /png|webp|gif|svg/.test(file.type), t = alpha ? 'image/webp' : 'image/jpeg';
      if (!/gif|svg/.test(file.type) && (Math.max(w, hh) > MAX || file.size > 3e6)) {
        const s = await draw(MAX, t); if (s && s.size < file.size) rec.full = s;
      }
      if (Math.max(w, hh) > PREV * 1.3 && file.type !== 'image/gif') rec.prev = await draw(PREV, t);
      rec.w = w; rec.h = hh;
    } catch { /* формат не открывается как картинка - останется файлом */ }
  }
  await db.write('blobs', [rec]);
  return rec;
}
export const forgetMedia = id => cache.delete(id);
export function media(id) {
  if (!cache.has(id)) { const p = db.get('blobs', id).then(b => b ? {
    full: URL.createObjectURL(b.full), prev: b.prev ? URL.createObjectURL(b.prev) : null,
    pw: b.w >= b.h ? PREV : PREV * b.w / b.h, name: b.name, type: b.full.type || b.type,
  } : null);
    cache.set(id, p); p.then(v => v || cache.delete(id), () => cache.delete(id)); }
  return cache.get(id);
}
