/*
 * FCMS offline shell (status review of 19 Dec 2026, item 1).
 *
 * Keeps the app's own pages and scripts on the device, so a screen opened
 * once still opens when the forecourt loses its connection. It keeps NO
 * business data: the API is on its own address and never passes through
 * here, and what a screen last read lives in the tab (lib/outbox.ts).
 *
 *   /_next/static/*   cache first: the file name changes with every build.
 *   pages             network first; the saved copy only when the network
 *                     fails, so a working connection always gets the new app.
 */
const SHELL = 'fcms-shell-v1';
const STATIC = 'fcms-static-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== SHELL && k !== STATIC) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;     // the API and fonts go straight out
  if (url.pathname === '/sw.js') return;

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) (await caches.open(STATIC)).put(req, res.clone());
      return res;
    })());
    return;
  }

  const page = req.mode === 'navigate' || req.headers.get('RSC') === '1';
  if (!page) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && !res.redirected) (await caches.open(SHELL)).put(req, res.clone());
      return res;
    } catch {
      const hit = await caches.match(req, { ignoreVary: true });
      if (hit) return hit;
      if (req.mode === 'navigate') {
        return new Response(
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
          '<title>No connection</title><body style="font:16px system-ui;padding:24px">' +
          '<h1 style="font-size:18px">No connection</h1>' +
          '<p>This screen has not been opened on this device before, so it cannot open without the internet.</p>' +
          '<p>Shift operations works offline once it has been opened here with a connection.</p>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
      throw new Error('offline');
    }
  })());
});
