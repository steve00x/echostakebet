// EchoStake service worker: makes the app installable and keeps it usable on a
// flaky connection. Live data (API, sockets) is never cached.
const VERSION = 'es-v4';
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const PRECACHE = ['/', '/manifest.webmanifest', '/favicon.svg', '/icon-192.png', '/theme-init.js', '/splash-init.js'];

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline · EchoStake</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f0c17;color:#fff;font-family:system-ui,sans-serif;text-align:center;padding:24px}
img{width:64px;height:64px}h1{font-size:22px;margin:18px 0 8px}p{opacity:.7;margin:0 0 20px}button{border:0;border-radius:999px;padding:12px 22px;font-weight:700;background:#ff5a4e;color:#fff;font-size:15px}</style></head>
<body><div><img src="/favicon.svg" alt=""><h1>You're offline</h1><p>Check your connection. Your bets and balance are safe.</p><button onclick="location.reload()">Try again</button></div></body></html>`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io')) return; // always live

  // Pages: network first so a new release shows straight away, but on a slow
  // link don't keep the player waiting: after 1.5 s open the saved copy (the
  // fresh page still lands in the cache for next time).
  if (req.mode === 'navigate') {
    const net = fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put('/', copy));
      }
      return res;
    });
    e.waitUntil(net.catch(() => undefined));
    e.respondWith(
      new Promise((resolve) => {
        let done = false;
        const finish = (r) => {
          if (!done && r) {
            done = true;
            resolve(r);
          }
        };
        const offline = () => new Response(OFFLINE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        const timer = setTimeout(async () => finish(await caches.match('/')), 1500);
        net.then(
          (res) => {
            clearTimeout(timer);
            finish(res);
          },
          async () => {
            clearTimeout(timer);
            finish((await caches.match('/')) || offline());
          },
        );
        // Nothing cached yet and the network is still slow: keep waiting for it.
      }),
    );
    return;
  }

  // Hashed build assets never change: cache first.
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.match(req).then(
        (hit) => hit || fetch(req).then((res) => {
          if (res.ok) caches.open(ASSETS).then((c) => c.put(req, res.clone()));
          return res;
        }),
      ),
    );
    return;
  }

  // Everything else (icons, manifest): serve cached, refresh in the background.
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req)
        .then((res) => {
          if (res.ok) caches.open(SHELL).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => hit);
      return hit || net;
    }),
  );
});

// ---- Push notifications ----
self.addEventListener('push', (e) => {
  let data = { title: 'EchoStake', body: '', url: '/notifications', tag: 'general' };
  try {
    data = { ...data, ...e.data.json() };
  } catch {
    /* plain-text or empty push */
  }
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: data.tag,
      renotify: true,
      data: { url: data.url },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.location.origin) && 'focus' in c) {
          c.navigate(url);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
