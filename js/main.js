import * as db from './db.js';
import { $, btn, calm, toast } from './util.js';
import { busyNow, openBoard, closeBoard, current, undo, redo, fit, reveal } from './board.js';
import { startSync, cloudButton, welcome } from './cloud.js';
import { renderHome, tree, INBOX, rename, quick, search, menu, backup, restore } from './home.js';

const root = document.documentElement;
function theme(t) { if (t) localStorage.theme = t; const s = localStorage.theme || 'auto'; root.dataset.theme = s === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : s; tint(); }
function tint() { const d = root.dataset.theme === 'dark'; $('meta[name=theme-color]').content = current() ? (d ? '#242424' : '#f0f0ef') : (d ? '#1b1b1b' : '#ffffff'); }
theme(); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { theme(); if (!current()) renderHome(); });

const go = (b, id) => { if (current()?.id === b) return reveal(id); sessionStorage.show = id; location.hash = b; };
const find = () => search(go);
let up = '';
/* «Назад» не должен копить лишние шаги в истории браузера */
const trail = [location.hash.slice(1)];
const back = () => { if (trail.length > 1 && trail.at(-2) === up) history.back(); else { trail.pop(); location.replace('#' + up); } };
$('#left').prepend(btn('back', 'Назад', back)); $('#crumb').onclick = back;
$('#right').append(btn('search', 'Найти (Ctrl+F)', find), btn('undo', 'Отменить (Ctrl+Z)', undo), btn('redo', 'Вернуть (Ctrl+Shift+Z)', redo), btn('fit', 'Показать весь лист (Shift+1)', () => fit()));
$('#right').children[1].id = 'undo'; $('#right').children[2].id = 'redo';
$('#name').onclick = () => current().id !== INBOX && rename(current(), () => { $('#name').textContent = document.title = current().name; });
$('#htools').append(cloudButton(), btn('search', 'Найти (Ctrl+F)', find), btn('more', 'Меню', e => menu(e.currentTarget, [
  ...[['auto', 'Тема как в системе'], ['light', 'Светлая тема'], ['dark', 'Тёмная тема']].filter(([t]) => t !== (localStorage.theme || 'auto')).map(([t, n]) => [n, () => { theme(t); renderHome(); }]),
  ['Сохранить копию в файл', backup], ['Загрузить копию', restore]])));
$('#first').onclick = () => rename(null); $('#quick').onclick = quick;
document.querySelectorAll('dialog').forEach(d => { d.addEventListener('pointerdown', e => { const r = d.getBoundingClientRect(); if (e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) d.close(); }); d.querySelector('.no')?.addEventListener('click', () => d.close()); });
$('#dquick textarea').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.target.form.requestSubmit(); });
addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF' && !$('dialog[open]')) { e.preventDefault(); find(); } });

let chain = Promise.resolve();
async function show() {
  const id = location.hash.slice(1), b = id && await db.get('boards', id);
  if (b && !b.del) {
    $('#home').hidden = true; $('#board').hidden = false; await openBoard(b); $('#name').textContent = document.title = b.name;
    const t = await tree(), p = t.parent.get(b.id), pb = p && t.bs.find(x => x.id === p);
    up = p || ''; $('#crumb').hidden = !pb; $('#crumb').textContent = pb ? pb.name + ' /' : '';
    $('#home').hidden = true; $('#board').hidden = false;
    const s = sessionStorage.show; delete sessionStorage.show; if (s) reveal(s);
  } else {
    if (id) history.replaceState(null, '', location.pathname);
    const from = current()?.id; await closeBoard(); document.title = 'Полотно';
    $('#board').hidden = true; $('#home').hidden = false; await renderHome();
    tint(); return from;
  }
  tint(); $('#fail').hidden = true;
}
function route() {
  chain = chain.then(async () => {
    if (!document.startViewTransition || calm() || document.hidden) return show();
    /* лист раскрывается из своей обложки и складывается обратно в неё */
    const stage = $('#stage'); if (current()) stage.style.viewTransitionName = 'sheet';
    let card;
    const t = document.startViewTransition(async () => {
      stage.style.viewTransitionName = ''; const from = await show();
      if (current()) stage.style.viewTransitionName = 'sheet';
      else if (from) { card = $(`[data-b="${CSS.escape(from)}"] .cover`); if (card) card.style.viewTransitionName = 'sheet'; }
    });
    await t.updateCallbackDone; await t.finished.catch(() => {}); stage.style.viewTransitionName = ''; if (card) card.style.viewTransitionName = '';
  }).catch(e => { console.error(e); $('#fail').hidden = false; });
}
addEventListener('hashchange', () => { const h = location.hash.slice(1); if (trail.at(-2) === h && trail.length > 1) trail.pop(); else if (trail.at(-1) !== h) trail.push(h); route(); });
/* Пришли правки с другого устройства: обновляем главную или уходим с удалённого листа */
let hm; const freshHome = () => { clearTimeout(hm); hm = setTimeout(() => { if (current()) return; if ($('dialog[open],.menu')) freshHome(); else renderHome(); }, 400); };
startSync({
  boards(recs) {
    const c = current(); if (!c) return freshHome();
    const r = recs.find(b => b.id === c.id); if (!r) return;
    if (r.del) { up = ''; location.replace('#'); toast('Этот лист удалили на другом устройстве'); } else if (r.name !== c.name) { c.name = r.name; $('#name').textContent = document.title = r.name; }
  },
  reset() { closeBoard().then(() => location.replace(location.pathname)); },
});
chain = show().then(() => { welcome(); if (new URLSearchParams(location.search).has('quick')) { history.replaceState(null, '', location.pathname); quick(); } setTimeout(() => db.sweep().catch(() => {}), 4000); })
  .catch(e => { console.error(e); $('#fail').hidden = false; });
/* Обновления приходят сами: проверяем при возврате в приложение и раз в минуту.
   Перезагружаемся, только когда человек ничего не пишет и не двигает. */
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller; let fresh = false;
  const swap = () => { if (fresh && !busyNow()) location.reload(); };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) { fresh = true; swap(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => {
    const look = () => { if (!document.hidden) r.update().catch(() => {}); };
    setInterval(() => { look(); swap(); }, 60000); document.addEventListener('visibilitychange', look);
  }).catch(() => {});
}
