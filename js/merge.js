/* Объединение правок с двух устройств. base - последняя общая версия, mine - своя, theirs - с сервера.
   Правило одно: ничего не терять. Правка сильнее удаления, а два разных текста остаются оба. */
const str = v => typeof v === 'string' ? (v.toWellFormed?.() ?? v).replace(/\0/g, '') : v;
/* вид, в котором запись уходит на сервер: без мусора, который база не примет */
export const plain = o => JSON.parse(JSON.stringify(o, (k, v) => str(v)));
const canon = v => Array.isArray(v) ? '[' + v.map(canon) + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])) + '}' : JSON.stringify(v) ?? 'null';
export const eq = (a, b) => canon(a) === canon(b);
/* время правки само по себе правкой не считаем */
const bare = o => { if (!o) return o; const { upd, nameUpd, orphaned, ...r } = o; return r.del ? { del: 1 } : r; };
export const same = (a, b) => eq(bare(a), bare(b));

const words = r => { const n = {}; return r.map(x => { const c = n[x.t] = (n[x.t] || 0) + 1; return { ...x, key: x.t + '\n' + c }; }); };
export function mergeRows(base, mine, theirs) {
  const b = new Map(words(base).map(r => [r.key, r])), t = words(theirs), tm = new Map(t.map(r => [r.key, r])), m = words(mine), mm = new Set(m.map(r => r.key));
  const out = m.filter(r => tm.has(r.key) || !b.has(r.key) || b.get(r.key).d !== r.d).map(r => { const o = b.get(r.key), x = tm.get(r.key); return x && (!o || o.d === r.d) ? { ...r, d: o ? x.d : r.d || x.d } : r; });
  t.forEach((r, i) => { if (b.has(r.key) || mm.has(r.key)) return; let p = i - 1, at = -1; while (p >= 0 && at < 0) at = out.findIndex(o => o.key === t[p--].key); out.splice(at < 0 && i ? out.length : at + 1, 0, r); });
  return out.map(({ key, ...r }) => r);
}
/* → { rec, extra }: extra - вторая версия текста, её кладём рядом отдельной заметкой */
export function merge(kind, base, mine, theirs) {
  const upd = Math.max(mine.upd || 0, theirs.upd || 0);
  if (mine.del && theirs.del) return { rec: theirs };
  if (mine.del) return { rec: base && same(base, theirs) ? mine : theirs };
  if (theirs.del) return { rec: base && same(base, mine) ? theirs : mine };
  if (kind === 'blob') return { rec: mine };
  if (kind === 'board') return { rec: { ...theirs, ...mine, name: !base || mine.name === base.name ? theirs.name : mine.name, upd } };
  const b = base && !base.del ? base : {}, rec = {}; let clash = false;
  for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const m = mine[k], t = theirs[k];
    let v = eq(m, t) || eq(t, b[k]) ? m : eq(m, b[k]) ? t : m;
    if (!eq(m, t) && !eq(t, b[k]) && !eq(m, b[k])) {
      if (k === 'rows' && Array.isArray(m) && Array.isArray(t)) v = mergeRows(b.rows || [], m, t);
      else if (k === 'cells' && Array.isArray(b.cells) && [m, t].every(c => c.length === b.cells.length && c.every((r, i) => r.length === b.cells[i].length)))
        v = m.map((r, i) => r.map((c, j) => { const o = b.cells[i][j], x = t[i][j]; if (c === x || x === o) return c; if (c === o) return x; clash = true; return c; }));
      else if (['html', 'title', 'cells'].includes(k)) clash = true;
    }
    if (v !== undefined) rec[k] = v;
  }
  rec.upd = upd; return { rec, extra: clash ? theirs : null };
}
