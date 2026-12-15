/* Kewbox service worker: интерфейс работает офлайн, данные всегда берутся с сервера (если он доступен) */
const VERSION = 'kewbox-v42';
const SHELL = ['/', '/index.html', '/bookmarks.js', '/syncmerge.js', '/app.js', '/styles.css', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/cats/cat1.jpg', '/icons/cats/cat2.jpg', '/icons/cats/cat3.jpg', '/icons/cats/cat4.jpg', '/icons/cats/cat5.jpg', '/icons/cats/cat6.jpg', '/icons/cats/cat7.jpg', '/icons/cats/cat8.jpg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // данные и синхронизация — только сеть, без участия кэша (приложение само хранит запасную копию)
  if (url.origin === location.origin && url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/favicon')) return;

  // favicon: сначала кэш (они почти не меняются)
  if (url.pathname.startsWith('/api/favicon')) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req); if (hit) return hit;
      const res = await fetch(req); if (res.ok) c.put(req, res.clone()); return res;
    }));
    return;
  }

  // шрифты и чужие ресурсы: из кэша, обновляем в фоне
  if (url.origin !== location.origin) {
    if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
      e.respondWith(caches.open(VERSION).then(async (c) => {
        const hit = await c.match(req);
        const net = fetch(req).then((r) => { if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; }).catch(() => hit);
        return hit || net;
      }));
    }
    return;
  }

  // файлы интерфейса: сначала сеть (всегда свежая версия), офлайн — из кэша
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html')))
  );
});
