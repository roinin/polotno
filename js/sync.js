/* Синхронизация. Заметки всегда живут на устройстве, облако догоняет:
   забрать новое → объединить → отправить своё. Любой шаг можно оборвать, следующий запуск продолжит. */
import * as db from './db.js';
import { URL_, KEY } from './config.js';
import { merge, same, plain } from './merge.js';
import { uid, toast } from './util.js';
import { held, absorb, clean, mediaArrived, sheetsChanged, working } from './board.js';
import { forgetMedia } from './media.js';

export const enabled = !!URL_;
const BUCKET = 'polotno', MAXFILE = 50 * 1048576, STORES = ['boards', 'items', 'blobs', 'dirty', 'sync', 'pend', 'meta'];
const lock = (name, opt, f) => navigator.locks ? navigator.locks.request(name, opt, f) : f(true);
const split = k => { const i = k.indexOf(':'); return [k.slice(0, i), k.slice(i + 1)]; };

/* ---------- вход ---------- */
export const session = () => { try { return JSON.parse(localStorage.cloud); } catch { return null; } };
const keepSession = s => { localStorage.cloud = JSON.stringify(s); };
class Fail extends Error { constructor(kind, status, body) { super(kind + ' ' + status + ' ' + (body?.message || body?.msg || body?.error_description || body?.error || '')); this.kind = kind; this.status = status; this.body = body || {}; } }
async function raw(path, o = {}, token) {
  let r; try { r = await fetch(URL_ + path, { ...o, headers: { apikey: KEY, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(typeof o.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...o.headers } }); }
  catch { throw new Fail('net', 0); }
  if (r.ok) return r;
  const b = await r.json().catch(() => ({})); throw new Fail(r.status === 401 ? 'auth' : r.status >= 500 || r.status === 429 ? 'down' : 'bad', r.status, b);
}
const accept = j => { const s = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + j.expires_in * 1000, uid: j.user.id, email: j.user.email }; keepSession(s); return s; };
async function token(force) {
  const old = session(); if (!old || old.dead) throw new Fail('auth', 0);
  if (!force && old.exp - Date.now() > 60000) return old.access;
  return lock('polotno-auth', {}, async () => { /* другая вкладка могла обновить вход раньше нас */
    const s = session(); if (!s || s.dead) throw new Fail('auth', 0); if (s.access !== old.access && s.exp - Date.now() > 60000) return s.access;
    try { return accept(await (await raw('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: s.refresh }) })).json()).access; }
    catch (e) { if (e.kind === 'bad' || e.kind === 'auth') { keepSession({ ...s, dead: 1 }); throw new Fail('auth', e.status); } throw e; }
  });
}
async function call(path, o) { try { return await raw(path, o, await token()); } catch (e) { if (e.kind !== 'auth' || !session() || session().dead) throw e; return raw(path, o, await token(true)); } }
export const rpc = async (name, args = {}) => (await call('/rest/v1/rpc/' + name, { method: 'POST', body: JSON.stringify(args) })).json();

export async function signIn(email, password, invite) {
  const j = await (await raw(invite == null ? '/auth/v1/token?grant_type=password' : '/auth/v1/signup', { method: 'POST', body: JSON.stringify({ email, password, ...(invite == null ? {} : { data: { invite } }) }) })).json();
  if (!j.access_token) throw new Fail('confirm', 0);
  const own = (await db.get('meta', 'owner'))?.v; if (own && own !== j.user.id) throw new Fail('other', 0);
  await db.write('meta', [{ k: 'owner', v: j.user.id }]); accept(j); navigator.storage?.persist?.(); scan = true; listen(); cycle();
}
export const newPassword = password => call('/auth/v1/user', { method: 'PUT', body: JSON.stringify({ password }) });
/* Выходим, только когда всё уже в облаке: после выхода заметки с устройства стираются */
export async function signOut() {
  await cycle(); if (state !== 'ok' || (await db.all('dirty')).length || (await db.all('pend')).length) return false;
  hush(); await call('/auth/v1/logout?scope=local', { method: 'POST' }).catch(() => {});
  delete localStorage.cloud; await db.wipe(); for (const k of Object.keys(localStorage)) if (k.startsWith('cam:')) delete localStorage[k];
  db.chan?.postMessage({ out: 1 }); set('out'); return true;
}

/* ---------- состояние ---------- */
let state = 'out', watch = () => {}, hooks = {};
const set = s => { state = s; watch(s); };
export const onState = f => { watch = f; f(state); };

/* ---------- забрать ---------- */
const cursor = async () => (await db.get('meta', 'cursor'))?.v || 0;
async function pull() {
  for (;;) {
    const rows = await rpc('pol_pull', { since: await cursor(), lim: 400 }); if (!rows.length) return;
    await db.atomic(['pend', 'sync', 'meta'], async x => {
      for (const r of rows) { const k = r.kind + ':' + r.id, st = await x.get('sync', k); if (!st || st.rev < r.rev) x.put('pend', { k, rev: r.rev, data: r.data }); }
      x.put('meta', { k: 'cursor', v: rows.at(-1).rev });
    });
    if (rows.length < 400) return;
  }
}
/* ---------- объединить ---------- */
const rank = { board: 0, blob: 1, item: 2 }, need = new Set(); let scan = true;
async function settle() {
  const all = (await db.all('pend')).sort((a, b) => rank[split(a.k)[0]] - rank[split(b.k)[0]]), items = [], boards = [], from = new Set(); if (!all.length) return;
  for (let n = 0; n < all.length; n += 200) await db.atomic(STORES, async x => {
    const fresh = new Map(), lift = async id => { const b = await x.get('boards', id); if (!b?.del) return; const { del, ...live } = b; live.upd = Date.now(); x.put('boards', live); x.mark('board', id); boards.push(live); };
    for (const p of all.slice(n, n + 200)) {
      const [kind, id] = split(p.k), theirs = p.data, st = await x.get('sync', p.k);
      if (st && st.rev >= p.rev) { x.del('pend', p.k); continue; }
      if (kind === 'item' && held(id)) continue;
      if (kind === 'board' && theirs.del && working() === id) continue;
      if (kind === 'blob') { x.put('sync', { k: p.k, rev: p.rev, base: theirs }); x.del('pend', p.k); x.del('dirty', p.k); continue; }
      const s = db.storeOf(kind), mine = await x.get(s, id), dirty = await x.get('dirty', p.k);
      const base = st?.sent && same(st.sent, theirs) ? theirs : st?.base; /* наша же правка, ответ на которую потерялся */
      let rec = theirs, extra = null; if (mine && dirty && !same(mine, theirs)) ({ rec, extra } = merge(kind, base, mine, theirs));
      const out = rec === mine ? mine : kind === 'board' ? { ...rec, id, name: String(rec.name ?? '').slice(0, 80) } : rec.del ? { id, board: String(rec.board ?? ''), del: 1, upd: rec.upd } : clean([{ ...rec, id }])[0];
      x.put('sync', { k: p.k, rev: p.rev, base: theirs }); x.del('pend', p.k);
      if (!out) continue; /* заметка из более новой версии приложения */
      if (mine?.board && mine.board !== out.board) from.add(mine.board);
      x.put(s, out); if (same(rec, theirs)) x.del('dirty', p.k); else x.mark(kind, id);
      if (kind === 'board') {
        boards.push(out);
        if (out.del) for (const d of await x.all('dirty')) { const [dk, di] = split(d.k); if (dk !== 'item') continue; const i = await x.get('items', di); if (i && !i.del && i.board === id) { await lift(id); break; } }
        continue;
      }
      items.push(out); if (out.del) continue;
      if (await x.get('dirty', 'board:' + out.board) || dirty) await lift(out.board);
      if (out.blob) need.add(out.blob); fresh.set(out.board, Math.max(fresh.get(out.board) || 0, out.upd || 0));
      const twin = extra && clean([{ ...extra, id: uid(), board: out.board, x: out.x + out.w + 24, y: out.y, upd: Date.now() }])[0];
      if (twin) { x.put('items', twin); x.mark('item', twin.id); items.push(twin); setTimeout(() => toast('Заметку правили сразу на двух устройствах. Вторая версия лежит рядом')); }
    }
    for (const [id, upd] of fresh) { const b = await x.get('boards', id); if (b && !b.del && b.upd < upd) x.put('boards', { ...b, upd }); }
  });
  if (!items.length && !boards.length) return;
  absorb(items); const by = new Map(); for (const i of items) (by.get(i.board) ?? by.set(i.board, []).get(i.board)).push(i.id);
  for (const b of from) by.set(b, items.map(i => i.id)); for (const [board, ids] of by) db.chan?.postMessage({ board, ids, far: 1 });
  if (boards.length) db.chan?.postMessage({ boards }); sheetsChanged(); hooks.boards?.(boards);
}

/* ---------- отправить ---------- */
const skip = new Set(), meta = b => ({ id: b.id, name: b.name, type: b.type, size: b.size, w: b.w, h: b.h, created: b.created, prev: !!b.prev });
const place = (id, prev) => '/storage/v1/object/' + BUCKET + '/' + session().uid + '/' + id + (prev ? '.p' : '');
const upload = (id, blob, prev) => call(place(id, prev), { method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream', 'x-upsert': 'true', 'cache-control': 'max-age=31536000' } });
async function push() {
  for (let round = 0; round < 1000; round++) {
    const wait = new Set((await db.all('pend')).map(p => p.k)), todo = (await db.all('dirty')).filter(d => !wait.has(d.k) && !skip.has(d.k + d.t)).sort((a, b) => (split(a.k)[0] === 'item') - (split(b.k)[0] === 'item')); if (!todo.length) return;
    /* файлы раньше заметок: другое устройство не увидит заметку без картинки */
    for (const d of todo.filter(d => d.k.startsWith('blob:'))) {
      const id = split(d.k)[1], b = await db.get('blobs', id), st = await db.get('sync', d.k);
      if (!b || (st?.base && !st.base.del)) { await db.atomic(['dirty'], async x => { if ((await x.get('dirty', d.k))?.t === d.t) x.del('dirty', d.k); }); continue; }
      if (b.orphaned) { skip.add(d.k + d.t); continue; }
      if (b.full.size > MAXFILE) { skip.add(d.k + d.t); toast('Файл «' + b.name + '» больше 50 МБ, он останется только на этом устройстве'); continue; }
      try { await upload(id, b.full); if (b.prev) await upload(id, b.prev, true); } catch (e) { if (e.kind !== 'bad') throw e; console.error(e); skip.add(d.k + d.t); if (!warned) { warned = true; toast('Файл «' + b.name + '» не поместился в облако, он есть только на этом устройстве'); } }
    }
    const batch = []; let size = 0;
    await db.atomic(STORES, async x => {
      for (const d of todo) {
        if (batch.length >= 200 || size > 1.5e6) break; if (skip.has(d.k + d.t)) continue; const [kind, id] = split(d.k), rec = await x.get(db.storeOf(kind), id), st = await x.get('sync', d.k);
        if (!rec || (rec.del && !st) || (st?.base && (kind === 'blob' ? !st.base.del : same(plain(rec), st.base)))) { if ((await x.get('dirty', d.k))?.t === d.t) x.del('dirty', d.k); continue; }
        const data = plain(kind === 'blob' ? meta(rec) : rec); size += JSON.stringify(data).length;
        x.put('sync', { k: d.k, rev: st?.rev || 0, base: st?.base, sent: data }); batch.push({ d, row: { kind, id, base: st?.rev || 0, data } });
      }
    });
    if (batch.length) await send(batch);
    if (batch.conflict) { await settle(); batch.conflict = false; }
  }
}
let warned = false;
async function send(batch) {
  let out; try { out = await rpc('pol_push', { rows: batch.map(b => b.row) }); }
  catch (e) {
    if (e.kind !== 'bad') throw e;
    if (batch.length > 1) { for (const b of batch) { await send([b]); } return; }
    console.error('не принято сервером', batch[0].row, e); skip.add(batch[0].d.k + batch[0].d.t); if (!warned) { warned = true; toast('Одна заметка не попала в облако, она есть только на этом устройстве'); } return;
  }
  const at = new Map(batch.map(b => [b.d.k, b]));
  await db.atomic(['dirty', 'sync', 'pend', 'meta'], async x => {
    const revs = new Set();
    for (const r of out) {
      const k = r.kind + ':' + r.id, b = at.get(k); if (!b) continue;
      if (!r.ok) { x.put('pend', { k, rev: r.rev, data: r.data }); batch.conflict = true; continue; }
      revs.add(r.rev); x.put('sync', { k, rev: r.rev, base: b.row.data }); if ((await x.get('dirty', k))?.t === b.d.t) x.del('dirty', k);
    }
    let c = (await x.get('meta', 'cursor'))?.v || 0; const was = c; while (revs.has(c + 1)) c++; if (c > was) x.put('meta', { k: 'cursor', v: c });
  });
}

/* ---------- фото и файлы, которых ещё нет на устройстве ---------- */
let loading = null;
async function fetchFiles() {
  if (scan) { scan = false; const have = new Set(await db.keys('blobs')); for (const i of await db.all('items')) if (!i.del && i.blob && !have.has(i.blob)) need.add(i.blob); }
  for (const id of [...need].reverse()) {
    if (await db.get('blobs', id)) { need.delete(id); continue; }
    const m = (await db.get('sync', 'blob:' + id))?.base; if (!m || m.del) continue;
    try {
      const take = async p => (await call(place(id, p).replace('/object/', '/object/authenticated/'), {})).blob();
      const { prev, ...info } = m, rec = { ...info, id, full: await take(), prev: prev ? await take(true) : null };
      await db.atomic(['blobs'], async x => { x.put('blobs', rec); }); need.delete(id); forgetMedia(id); mediaArrived(id); hooks.boards?.([]);
    } catch (e) { if (e.kind !== 'bad') throw e; console.error(e); need.delete(id); }
  }
}

/* ---------- запуск ---------- */
let running = null, again = false;
export function cycle() {
  if (!enabled || !session()) return Promise.resolve(); if (session().dead) { set('auth'); return Promise.resolve(); }
  if (running) { again = true; return running; }
  const slow = setTimeout(() => set('busy'), 700);
  return running = lock('polotno-sync', {}, async () => {
    if (!session()) return; await pull(); await settle(); await push(); await settle(); await push();
  }).then(() => { clearTimeout(slow); if (session()) set(skip.size && warned ? 'part' : 'ok'); (loading ??= fetchFiles().catch(e => console.warn(e)).finally(() => { loading = null; })); tidy(); },
    e => { clearTimeout(slow); if (!['net', 'auth'].includes(e.kind)) console.error(e); set(e.kind === 'net' ? 'off' : e.kind === 'auth' ? 'auth' : e.name === 'QuotaExceededError' ? 'full' : 'err'); })
    .finally(() => { running = null; if (again) { again = false; soon(300); } });
}
let timer; const soon = (ms = 800) => { clearTimeout(timer); timer = setTimeout(cycle, ms); };
/* раз в неделю убираем из облака файлы, которых два месяца нет ни в одной заметке */
async function tidy() {
  if (state !== 'ok' || Date.now() - (localStorage.tidy || 0) < 7 * 864e5) return; localStorage.tidy = Date.now();
  try { const ids = await rpc('pol_unused_files'); if (ids.length) await call('/storage/v1/object/' + BUCKET, { method: 'DELETE', body: JSON.stringify({ prefixes: ids.flatMap(i => [session().uid + '/' + i, session().uid + '/' + i + '.p']) }) }); } catch (e) { console.warn(e); }
}

/* мгновенный сигнал от сервера; если он не работает, просто проверяем чаще */
let ws = null, beat, live = false, retry = 0;
const hush = () => { clearInterval(beat); live = false; const w = ws; ws = null; w?.close(); };
async function listen() {
  if (!enabled || ws || document.hidden || !session() || session().dead) return;
  let t; try { t = await token(); } catch { return; } if (ws || document.hidden || !session()) return;
  const s = session(), me = ws = new WebSocket(URL_.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(KEY) + '&vsn=1.0.0'); let n = 1; const say = (topic, event, payload) => me.readyState === 1 && me.send(JSON.stringify({ topic, event, payload, ref: String(n++), join_ref: '1' }));
  me.onopen = () => {
    say('realtime:pol', 'phx_join', { config: { broadcast: { ack: false, self: false }, presence: { key: '' }, postgres_changes: [{ event: '*', schema: 'public', table: 'pol_heads', filter: 'owner=eq.' + s.uid }] }, access_token: t });
    beat = setInterval(async () => { say('phoenix', 'heartbeat', {}); try { const f = await token(); if (f !== t) { t = f; say('realtime:pol', 'access_token', { access_token: f }); } } catch { /* сообщит cycle */ } }, 25000);
  };
  me.onmessage = async e => {
    const m = JSON.parse(e.data); if (m.event === 'system' && m.payload?.status === 'ok') { live = true; retry = 0; soon(0); }
    if (m.event === 'postgres_changes' && m.payload?.data?.record?.rev > await cursor()) soon(60);
  };
  me.onclose = () => { if (ws !== me) return; hush(); setTimeout(listen, Math.min(60000, 3000 * 2 ** retry++)); };
}
export function start(h) {
  hooks = h; if (!enabled) return; if (session()) set(session().dead ? 'auth' : 'ok');
  db.onDirty(() => { db.chan?.postMessage({ dirty: 1 }); soon(); });
  db.chan?.addEventListener('message', e => { if (e.data.boards) { sheetsChanged(); hooks.boards?.(e.data.boards); } if (e.data.out) { hush(); set('out'); hooks.reset?.(); } });
  let last = 0; const poll = () => { if (!document.hidden && Date.now() - last > (live ? 60000 : 15000)) { last = Date.now(); cycle(); } }; setInterval(poll, 5000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { cycle(); hush(); } else { cycle(); listen(); } });
  addEventListener('online', () => { cycle(); listen(); }); addEventListener('offline', () => session() && set('off'));
  cycle(); listen();
}
export const poke = () => { scan = true; soon(0); };
