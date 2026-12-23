/* Всё хранится на устройстве. У каждой записи есть upd (время правки) и del (пометка
   об удалении) - этого достаточно, чтобы позже добавить синхронизацию. */
let p;
const open = () => p ??= new Promise((ok, no) => {
  const r = indexedDB.open('polotno', 1);
  r.onupgradeneeded = () => {
    const d = r.result;
    d.createObjectStore('boards', { keyPath: 'id' });
    d.createObjectStore('items', { keyPath: 'id' }).createIndex('board', 'board');
    d.createObjectStore('blobs', { keyPath: 'id' });
  };
  r.onsuccess = () => { const d = r.result; d.onclose = () => { p = null; }; d.onversionchange = () => { d.close(); p = null; }; ok(d); };
  r.onerror = () => { p = null; no(r.error); };
});
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const read = async (s, f) => req(f((await open()).transaction(s).objectStore(s)));
export const get = (s, id) => read(s, o => o.get(id));
export const all = s => read(s, o => o.getAll());
export const itemsOf = async b => (await read('items', o => o.index('board').getAll(b))).filter(i => !i.del);
export async function write(s, puts = [], dels = []) {
  const t = (await open()).transaction(s, 'readwrite'), o = t.objectStore(s);
  puts.forEach(x => o.put(x)); dels.forEach(x => o.delete(x));
  return new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error); });
}
/* Несколько хранилищ одной операцией: либо записалось всё, либо ничего */
export async function writeAll(map) {
  const t = (await open()).transaction(Object.keys(map), 'readwrite');
  for (const [s, l] of Object.entries(map)) l.forEach(x => t.objectStore(s).put(x));
  return new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error); });
}
/* Заметки плюс отметка «лист изменён»; название и удаление листа при этом не трогаем */
export async function saveItems(recs) {
  const t = (await open()).transaction(['items', 'boards'], 'readwrite'), o = t.objectStore('items'), b = t.objectStore('boards');
  recs.forEach(x => o.put(x));
  for (const id of new Set(recs.map(r => r.board))) { const g = b.get(id); g.onsuccess = () => { if (g.result && !g.result.del) b.put({ ...g.result, upd: Date.now() }); }; }
  return new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error); });
}
export const chan = 'BroadcastChannel' in self ? new BroadcastChannel('polotno') : null;
export const tell = recs => { for (const id of new Set(recs.map(r => r.board))) chan?.postMessage({ board: id, ids: recs.map(r => r.id) }); };
export const boards = async () => (await all('boards')).filter(b => !b.del).sort((a, b) => b.upd - a.upd);

/* Файл без заметки удаляем через сутки после того, как он стал не нужен: до этого работает отмена.
   Заметки листов, удалённых больше месяца назад, стираем окончательно. */
export async function sweep() {
  const now = Date.now(), old = new Set((await all('boards')).filter(b => b.del && now - b.upd > 30 * 864e5).map(b => b.id));
  const items = await all('items'), dead = items.filter(i => !i.del && old.has(i.board)); if (dead.length) await write('items', dead.map(i => ({ id: i.id, board: i.board, del: 1, upd: now })));
  const used = new Set(items.filter(i => !i.del && !old.has(i.board)).map(i => i.blob)), mark = [], gone = [];
  for (const b of await all('blobs')) {
    if (used.has(b.id)) { if (b.orphaned) { delete b.orphaned; mark.push(b); } }
    else if (!b.orphaned) mark.push({ ...b, orphaned: now }); else if (now - b.orphaned > 864e5) gone.push(b.id);
  }
  if (mark.length || gone.length) await write('blobs', mark, gone);
}
