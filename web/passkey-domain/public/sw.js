/*
 * Hiy's service worker (D-110): hand-written, no library. It does three things and nothing else:
 *   1. keeps the app's own pages and scripts so Hiy opens with no connection;
 *   2. never touches anything that is not a GET to this site (the relay, uploads, other sites go straight through);
 *   3. never stores a balance or any answer from the relay: the app keeps its own last balance and marks it stale.
 * Bump VERSION to drop everything it kept.
 */
const VERSION = "v1";
const SHELL = "hiy-shell-" + VERSION;
const ASSETS = "hiy-assets-" + VERSION;
const SHELL_URLS = ["/app", "/manifest.webmanifest", "/favicon.svg", "/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL).then((cache) => cache.addAll(SHELL_URLS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // The app's page: the network first, so an update arrives; the kept copy when there is no connection.
  if (request.mode === "navigate" && (url.pathname === "/app" || url.pathname.startsWith("/app/"))) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(SHELL).then((cache) => cache.put("/app", copy)));
          }
          return response;
        })
        .catch(() => caches.match("/app").then((kept) => kept || Response.error())),
    );
    return;
  }

  // Scripts, styles and images the build gives a fingerprint to never change: kept once, used forever.
  if (url.pathname.startsWith("/_next/static/") || SHELL_URLS.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((kept) => {
        if (kept) return kept;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(ASSETS).then((cache) => cache.put(request, copy)));
          }
          return response;
        });
      }),
    );
  }
});
