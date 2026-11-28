// Opens instantly from the phone's own copy, and fetches the newest version in the background for next time.
// The page itself (the bill link) still goes to the network first. Bump CACHE on every deploy: the new
// worker then downloads a complete, matching set of files before it takes over.
const CACHE = "pax-v5";
const SHELL = ["./", "index.html", "style.css", "app.js", "api.js", "config.js", "split.js", "ui.js", "icons.js", "duitnow.js",
  "games.js", "ocr.js", "paddle-lines.js", "vendor/paddle.js", "vendor/supabase.js", "vendor/qrcode.js", "icon.svg", "manifest.webmanifest"];

self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  const fresh = fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  });
  if (e.request.mode === "navigate") {
    e.respondWith(fresh.catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html"))));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => {
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return fresh;
  }));
});
