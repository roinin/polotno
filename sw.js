/* При каждом обновлении приложения поменяй VERSION - тогда у всех загрузится новая сборка. */
const VERSION = 'polotno-1798052835';
const FILES = ['./', 'app.css', 'manifest.webmanifest', 'icons/180.png', 'icons/192.png', 'icons/512.png', ...['main', 'board', 'home', 'items', 'media', 'db', 'util', 'cloud', 'sync', 'merge', 'config'].map(f => `js/${f}.js`)];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('polotno-') && n !== VERSION).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  /* при разработке на своём компьютере сначала берём свежие файлы */
  const local = u.hostname === 'localhost', from = () => caches.open(VERSION).then(c => c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true }));
  e.respondWith(local ? fetch(e.request).catch(from) : from().then(r => r || fetch(e.request)));
});
