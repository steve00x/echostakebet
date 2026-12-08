// EchoStake service worker: makes the app installable and keeps it usable on a
// flaky connection. Live data (API, sockets) is never cached.
// v5: drops copies of ngrok's warning page that v4 could have saved as the app.
// v9: drops HTML pages an older server sent in place of new scripts.
// v10: drops saved pages whose security policy blocked chat photos and voice notes.
const VERSION = 'es-v12';
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const PRECACHE = ['/', '/manifest.webmanifest', '/favicon.svg', '/icon-192.png', '/theme-init.js', '/splash-init.js'];

// While EchoStake runs behind a free ngrok tunnel, ngrok answers browsers with
// its own "You are about to visit" page (200 OK!) unless this header is sent.
// The installed app can't click through that page, so every request we make
// carries the header, and that page is never saved as the app.
const BYPASS = { 'ngrok-skip-browser-warning': '1' };
const isTunnelPage = (res) => !!res && res.headers.has('ngrok-error-code');
const cacheable = (res) => res && res.ok && !isTunnelPage(res);
/** A build file is only kept if it really is one (never an HTML page sent in its place). */
const isAsset = (res) => cacheable(res) && !/text\/html/i.test(res.headers.get('content-type') || '');

/** Fetch from the network with the tunnel header (same-origin only). */
function net(req) {
  const url = typeof req === 'string' ? req : req.url;
  if (typeof req !== 'string' && req.mode !== 'navigate') {
    // Same origin only, so a plain same-origin fetch can carry the header (a no-cors copy couldn't).
    return fetch(url, { headers: withBypass(req.headers), credentials: 'same-origin' }).catch(() => fetch(req));
  }
  // A navigation can't be copied with new headers: fetch the same URL ourselves.
  return fetch(url, { headers: BYPASS, credentials: 'same-origin', redirect: 'follow' }).then(
    (res) => (res.redirected ? fetch(req) : res),
    () => fetch(req),
  );
}
function withBypass(h) {
  const out = new Headers(h);
  out.set('ngrok-skip-browser-warning', '1');
  return out;
}

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline · EchoStake</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f0c17;color:#fff;font-family:system-ui,sans-serif;text-align:center;padding:24px}
img{width:64px;height:64px}h1{font-size:22px;margin:18px 0 8px}p{opacity:.7;margin:0 0 20px}button{border:0;border-radius:999px;padding:12px 22px;font-weight:700;background:#ff5a4e;color:#fff;font-size:15px}</style></head>
<body><div><img src="/favicon.svg" alt=""><h1>You're offline</h1><p>Check your connection. Your bets and balance are safe.</p><button onclick="location.reload()">Try again</button></div></body></html>`;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL)
      .then((c) => Promise.all(PRECACHE.map((u) => net(u).then((res) => (cacheable(res) ? c.put(u, res) : undefined)).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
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
    const page = net(req).then((res) => {
      if (cacheable(res)) {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put('/', copy));
      }
      return res;
    });
    e.waitUntil(page.catch(() => undefined));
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
        const saved = async () => {
          const hit = await caches.match('/');
          return isTunnelPage(hit) ? undefined : hit;
        };
        const timer = setTimeout(async () => finish(await saved()), 1500);
        page.then(
          async (res) => {
            clearTimeout(timer);
            // Still got ngrok's page (no header support?): the saved app is better.
            finish(isTunnelPage(res) ? (await saved()) || res : res);
          },
          async () => {
            clearTimeout(timer);
            finish((await saved()) || offline());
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
        (hit) => hit || net(req).then((res) => {
          if (isAsset(res)) caches.open(ASSETS).then((c) => c.put(req, res.clone()));
          return res;
        }),
      ),
    );
    return;
  }

  // Everything else (icons, manifest): serve cached, refresh in the background.
  e.respondWith(
    caches.match(req).then((hit) => {
      const fresh = net(req)
        .then((res) => {
          if (cacheable(res)) caches.open(SHELL).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => hit);
      return hit || fresh;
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
  // An incoming call: a heads-up alert with Answer and Decline that rings (vibrates) and stays until acted on.
  if (data.type === 'call') {
    e.waitUntil(
      self.registration.showNotification(data.title, {
        body: data.body,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: data.tag,
        renotify: true,
        requireInteraction: true,
        silent: false,
        vibrate: [600, 300, 600, 300, 600, 300, 600, 300, 600],
        actions: [
          { action: 'decline', title: 'Decline' },
          { action: 'answer', title: 'Answer' },
        ],
        data: { url: data.url, type: 'call', callId: data.callId, token: data.token },
      }),
    );
    return;
  }
  // The call ended unanswered: replace the ringing alert (same tag) with a missed-call one.
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: data.tag,
      renotify: data.type !== 'call-end',
      data: { url: data.url },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  // Decline from the call alert: end the call without opening the app.
  if (d.type === 'call' && e.action === 'decline') {
    e.waitUntil(
      fetch('/api/v1/calls/' + d.callId + '/decline-alert', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'ngrok-skip-browser-warning': '1' },
        body: JSON.stringify({ token: d.token }),
      }).catch(() => undefined),
    );
    return;
  }
  // Answer (or tapping the alert): open the app on the call; "answer" picks it up straight away.
  let target = d.url || '/';
  if (d.type === 'call' && e.action === 'answer') target += (target.includes('?') ? '&' : '?') + 'answer=1';
  const url = new URL(target, self.location.origin).href;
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
