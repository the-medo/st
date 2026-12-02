const CACHE = 'stapp-shell-__BUILD_ID__';
const FILES = __FILES__;
const RELEASES = 'stapp-property-releases-v1';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map(path => new Request(path, {cache: 'reload'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const prior = await caches.keys();
    await Promise.all(prior.filter(key => key.startsWith('stapp-shell-') && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const {origin, pathname} = new URL(event.request.url);
  if (event.request.method !== 'GET' || origin !== self.location.origin) return;
  if (pathname === '/') {
    event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then(cache => cache.match('/'))));
  } else if (/^\/droid-world\/releases\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/index\.html$/.test(pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(RELEASES);
      // Releases are immutable. Retain the latest few used on this faceplate across shell upgrades.
      const saved = await cache.match(pathname);
      if (saved) return saved;
      const response = await fetch(event.request);
      if (response.ok && response.headers.get('Content-Type')?.startsWith('text/html')) {
        await cache.put(pathname, response.clone());
        const keys = await cache.keys();
        await Promise.all(keys.slice(0, -4).map(key => cache.delete(key)));
      }
      return response;
    })());
  } else if (pathname.startsWith('/assets/')) {
    event.respondWith(caches.open(CACHE).then(async cache => await cache.match(event.request) || fetch(event.request)));
  }
});
