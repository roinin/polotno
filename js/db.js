/* Всё хранится на устройстве, облако - вторая копия. Каждая правка в той же операции
   помечается в dirty: по этим пометкам sync.js знает, что ещё не отправлено.
   sync - последняя версия с сервера, pend - пришедшее, но ещё не объединённое, meta - счётчик и владелец. */
const KIND = { boards: 'board', items: 'item', blobs: 'blob' }, STORE = { board: 'boards', item: 'items', blob: 'blobs' };
let ping = null, tok = 0;
export const onDirty = f => { ping = f; };
const mark = (t, s, recs) => { const d = t.objectStore('dirty'); for (const r of recs) d.put({ k: KIND[s] + ':' + r.id, t: Date.now() + '.' + ++tok + Math.random() }); };
const done = (t, dirty) => new Promise((ok, no) => { t.oncomplete = () => { ok(); if (dirty) ping?.(); }; t.onerror = t.onabort = () => no(t.error); });
let p;
const open = () => p ??= new Promise((ok, no) => {
  const r = indexedDB.open('polotno', 2);
  r.onupgradeneeded = e => {
    const d = r.result;
    if (e.oldVersion < 1) {
      d.createObjectStore('boards', { keyPath: 'id' });
      d.createObjectStore('items', { keyPath: 'id' }).createIndex('board', 'board');
      d.createObjectStore('blobs', { keyPath: 'id' });
    }
    for (const s of ['dirty', 'sync', 'pend', 'meta']) d.createObjectStore(s, { keyPath: 'k' });
    /* всё, что было до облака, считаем неотправленным */
    if (e.oldVersion === 1) for (const s in KIND) r.transaction.objectStore(s).getAllKeys().onsuccess = x => mark(r.transaction, s, x.target.result.map(id => ({ id })));
  };
  r.onsuccess = () => { const d = r.result; d.onclose = () => { p = null; }; d.onversionchange = () => { d.close(); p = null; }; ok(d); };
  r.onerror = () => { p = null; no(r.error); };
});
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const read = async (s, f) => req(f((await open()).transaction(s).objectStore(s)));
export const get = (s, id) => read(s, o => o.get(id));
export const keys = s => read(s, o => o.getAllKeys());
export const all = s => read(s, o => o.getAll());
export const itemsOf = async b => (await read('items', o => o.index('board').getAll(b))).filter(i => !i.del);
export async function write(s, puts = [], dels = []) {
  const own = s in KIND, t = (await open()).transaction(own ? [s, 'dirty'] : s, 'readwrite'), o = t.objectStore(s);
  puts.forEach(x => o.put(x)); dels.forEach(x => o.delete(x)); if (own) mark(t, s, puts);
  return done(t, own && puts.length);
}
/* Несколько хранилищ одной операцией: либо записалось всё, либо ничего */
export async function writeAll(map) {
  const t = (await open()).transaction([...Object.keys(map), 'dirty'], 'readwrite');
  for (const [s, l] of Object.entries(map)) { l.forEach(x => t.objectStore(s).put(x)); mark(t, s, l); }
  return done(t, true);
}
/* Заметки плюс отметка «лист изменён»; название и удаление листа при этом не трогаем */
export async function saveItems(recs) {
  const t = (await open()).transaction(['items', 'boards', 'dirty'], 'readwrite'), o = t.objectStore('items'), b = t.objectStore('boards');
  recs.forEach(x => o.put(x)); mark(t, 'items', recs);
  for (const id of new Set(recs.map(r => r.board))) { const g = b.get(id); g.onsuccess = () => { if (g.result && !g.result.del) b.put({ ...g.result, upd: Date.now() }); }; }
  return done(t, true);
}
/* Операция синхронизации: читает и пишет несколько хранилищ разом и не помечает записи как правки.
   f получает помощника; внутри можно ждать только его чтения. */
export async function atomic(stores, f) {
  const t = (await open()).transaction(stores, 'readwrite'), end = done(t);
  const x = { get: (s, k) => req(t.objectStore(s).get(k)), all: s => req(t.objectStore(s).getAll()), put: (s, v) => t.objectStore(s).put(v), del: (s, k) => t.objectStore(s).delete(k), mark: (kind, id) => mark(t, STORE[kind], [{ id }]) };
  let r; try { r = await f(x); } catch (e) { end.catch(() => {}); try { t.abort(); } catch { /* уже закрыта */ } throw e; }
  await end; return r;
}
export const storeOf = kind => STORE[kind];
export const wipe = () => atomic(['boards', 'items', 'blobs', 'dirty', 'sync', 'pend', 'meta'], async x => { for (const s of ['boards', 'items', 'blobs', 'dirty', 'sync', 'pend', 'meta']) for (const r of await x.all(s)) x.del(s, r.id ?? r.k); });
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
