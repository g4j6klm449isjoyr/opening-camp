// Offline support: app shell cache-first, game data network-first.
const CACHE = "oc-v19";
const SHELL = ["./", "index.html", "styles.css", "app.js", "manifest.webmanifest",
  "vendor/chessground.min.js", "vendor/chess.js", "plan.js", "games.js", "book.js", "engine.js", "train.js", "explore.js", "verify.js", "log.js", "evalbar.js", "note.js", "play.js", "secondary.js", "stats.js", "charts.js", "report.js", "drill.js", "vendor/stockfish.js", "vendor/stockfish.wasm", "vendor/chessground.base.css", "vendor/chessground.brown.css",
  "vendor/chessground.cburnett.css", "icons/icon-192.png", "data/app-data.json"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) =>
  Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // everything except the big vendor/engine files and icons: network first, so updates show at once
  if (!url.pathname.includes("/vendor/") && !url.pathname.includes("/icons/")) {
    e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); return r; })
      .catch(() => caches.match(e.request)));
  } else {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
  }
});
