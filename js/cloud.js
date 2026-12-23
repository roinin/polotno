/* Окна облака: вход, приглашение, недавно удалённые */
import * as db from './db.js';
import { $, h, toast } from './util.js';
import { textOf, NAMES } from './items.js';
import { clean } from './board.js';
import { renderHome, INBOX } from './home.js';
import { enabled, start, onState, session, signIn, signOut, newPassword, rpc, poke } from './sync.js';

const SAY = { out: ['Войти', 'Заметки хранятся только на этом устройстве.'], ok: ['В облаке', 'Все заметки сохранены в облаке и видны на твоих устройствах.'], busy: ['Сохраняю…', 'Отправляю и забираю правки.'], off: ['Нет сети', 'Заметки на устройстве. Отправлю, когда появится интернет.'], auth: ['Войди снова', 'Вход устарел. Заметки на устройстве, после входа они отправятся.'], err: ['Облако молчит', 'Сервер не отвечает. Заметки на устройстве, я пробую ещё раз.'], full: ['Нет места', 'На устройстве кончилось место, новые заметки из облака не помещаются.'], part: ['Не всё', 'Часть файлов или заметок не поместилась в облако, они есть только на этом устройстве.'] };
let now = 'out'; const came = location.hash; /* возврат по ссылке из письма */
export function cloudButton() {
  const b = h('button', { type: 'button', id: 'cloud', hidden: !enabled, onclick: () => now === 'out' || now === 'auth' ? login() : account() });
  onState(s => { now = s; b.textContent = SAY[s][0]; b.dataset.s = s; if ($('#dcloud').open) $('#dcloud .say').textContent = about(); }); return b;
}
const about = () => (session()?.email ? session().email + '. ' : '') + SAY[now][1];
const WHY = e => e.kind === 'net' ? 'Нет связи с сервером. Проверь интернет.' : e.kind === 'confirm' ? 'Почти готово. Открой письмо от Supabase, нажми ссылку в нём и войди здесь.' : e.kind === 'other' ? 'На этом устройстве лежат заметки другого аккаунта. Войди в него.'
  : /pol_invite|saving new user/i.test(e.message) ? 'Код приглашения не подошёл или уже использован.' : /already/i.test(e.message) ? 'Такая почта уже есть. Нажми «Уже есть вход».' : /credentials/i.test(e.message) ? 'Почта или пароль не подошли.' : /not confirmed/i.test(e.message) ? 'Почта ещё не подтверждена. Открой письмо и нажми ссылку в нём.' : /not authorized/i.test(e.message) ? 'На эту почту письмо не отправить. Возьми ту, с которой заведён Supabase.' : /password/i.test(e.message) ? 'Пароль слишком простой. Возьми длиннее, с буквами и цифрами.' : e.status === 429 ? 'Слишком много попыток. Подожди пару минут.' : 'Не получилось. Попробуй ещё раз чуть позже.';
export function login(code) {
  const d = $('#dlogin'), f = d.querySelector('form'), el = f.elements; let fresh = code != null, busy = false;
  const draw = () => {
    d.querySelector('h2').textContent = fresh ? 'Новый аккаунт' : 'Вход'; d.querySelector('.say').textContent = fresh ? 'Придумай пароль. Заметки с этого устройства попадут в твой аккаунт.' : 'Одни и те же заметки на телефоне и компьютере.';
    d.querySelector('.inv').hidden = !fresh; el.invite.required = fresh; el.pass.autocomplete = fresh ? 'new-password' : 'current-password'; f.querySelector('.go').textContent = fresh ? 'Создать' : 'Войти'; f.querySelector('.swap').textContent = fresh ? 'Уже есть вход' : 'Есть приглашение'; f.querySelector('.err').textContent = '';
  };
  f.querySelector('.swap').onclick = () => { fresh = !fresh; draw(); }; draw(); el.invite.value = code || ''; el.pass.value = ''; el.email.value ||= session()?.email || ''; if (!d.open) d.showModal();
  f.onsubmit = async e => {
    e.preventDefault(); if (busy) return; busy = true; f.querySelector('.go').disabled = true; f.querySelector('.err').textContent = '';
    try { await signIn(el.email.value.trim(), el.pass.value, fresh ? el.invite.value.trim() : undefined); el.pass.value = ''; d.close(); toast('Готово. Заметки теперь общие'); } catch (x) { if (x.kind === 'confirm') { fresh = false; draw(); } f.querySelector('.err').textContent = WHY(x); }
    busy = false; f.querySelector('.go').disabled = false;
  };
}
function account() {
  const d = $('#dcloud'), act = (n, f) => h('button', { type: 'button', onclick: f }, n); const err = d.querySelector('.err'); d.querySelector('.say').textContent = about(); err.textContent = '';
  d.querySelector('.acts').replaceChildren(act('Недавно удалённые', () => { d.close(); trash(); }), act('Пригласить друга', () => invite(d)), act('Сменить пароль', () => { d.close(); password(); }), act('Выйти на этом устройстве', async () => {
    err.textContent = 'Проверяю, что всё сохранено…';
    if (await signOut()) { d.close(); await renderHome(); toast('Ты вышел. Заметки остались в облаке'); } else err.textContent = 'Пока выйти нельзя: не все заметки отправлены в облако. Проверь интернет и попробуй ещё раз.';
  })); d.showModal();
}
async function invite(d) {
  try {
    const url = location.origin + location.pathname + '?invite=' + await rpc('pol_invite'); d.close();
    const copy = () => navigator.clipboard.writeText(url).then(() => toast('Ссылка скопирована. Она на одного человека, действует 30 дней'), () => prompt('Скопируй ссылку для друга', url));
    if (navigator.share && matchMedia('(pointer: coarse)').matches) toast('Приглашение готово, на одного человека', 'Отправить', () => navigator.share({ title: 'Полотно', url }).catch(() => {})); else toast('Приглашение готово, на одного человека', 'Скопировать', copy);
  } catch (e) { d.querySelector('.err').textContent = e.status === 403 ? 'Приглашать может только хозяин облака.' : WHY(e); }
}
function password() {
  const d = $('#dpass'), f = d.querySelector('form'); f.elements.pass.value = ''; f.querySelector('.err').textContent = ''; d.showModal();
  f.onsubmit = async e => { e.preventDefault(); try { await newPassword(f.elements.pass.value); f.elements.pass.value = ''; d.close(); toast('Пароль сменён'); } catch (x) { f.querySelector('.err').textContent = WHY(x); } };
}
async function trash() {
  const d = $('#dtrash'), out = d.querySelector('.res'); out.replaceChildren(h('p', {}, 'Загружаю…')); d.showModal();
  let list; try { list = await rpc('pol_trash'); } catch (e) { out.replaceChildren(h('p', {}, WHY(e))); return; }
  const bs = new Map((await db.all('boards')).map(b => [b.id, b])), day = t => new Date(t).toLocaleDateString('ru', { day: 'numeric', month: 'long' });
  const rows = list.map(({ kind, data, at }) => {
    const it = kind === 'item' ? clean([data])[0] : data; if (!it) return null;
    const name = kind === 'board' ? it.name : textOf(it).replace(/\s+/g, ' ').slice(0, 90) || it.name || NAMES[it.type], where = kind === 'board' ? 'Лист' : bs.get(it.board)?.name || 'Лист удалён';
    const row = h('div', { class: 'del' }, h('div', {}, h('b', {}, name), h('small', {}, where + ', удалено ' + day(at))), h('button', { type: 'button', onclick: async () => {
      const upd = Date.now();
      if (kind === 'board') { const { del, ...b } = it; await db.write('boards', [{ ...b, upd }]); }
      else { const old = await db.get('boards', it.board), b = old && !old.del ? old : { id: INBOX, name: 'Входящие', created: upd, ...(await db.get('boards', INBOX)) }; const { del, ...b2 } = b; await db.writeAll({ items: [{ ...it, board: b.id, upd }], boards: [{ ...b2, upd }] }); }
      poke(); row.remove(); if (!out.childElementCount) empty(); renderHome(); toast(kind === 'board' ? 'Лист вернулся' : 'Заметка вернулась');
    } }, 'Вернуть')); return row;
  }).filter(Boolean);
  const empty = () => out.replaceChildren(h('p', {}, 'Пусто. Удалённое хранится здесь 30 дней.')); if (rows.length) out.replaceChildren(...rows); else empty();
}
export function welcome() {
  if (enabled && !session() && /type=signup/.test(came)) { login(); $('#dlogin .err').textContent = 'Почта подтверждена, теперь войди.'; return; }
  if (enabled && /error_code=/.test(came)) toast('Ссылка из письма устарела. Попробуй войти: почта могла уже подтвердиться');
  const code = new URLSearchParams(location.search).get('invite'); if (!code || !enabled) return; history.replaceState(null, '', location.pathname + location.hash);
  if (session()) toast('Ты уже вошёл, приглашение не нужно'); else login(code);
}
export const startSync = hooks => start({ ...hooks });
