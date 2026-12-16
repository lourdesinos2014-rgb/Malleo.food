const CACHE_NAME = "malleo-shell-v1";
const SHELL = ["./", "./index.html", "./styles.css", "./app.mjs", "./config.js", "./manifest.webmanifest", "./favicon.svg"];
const STATIC_FILES = ["/index.html", "/styles.css", "/app.mjs", "/config.js", "/manifest.webmanifest", "/favicon.svg"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  const isAppNavigation = request.mode === "navigate" && (url.pathname === "/" || url.pathname.endsWith("/index.html"));
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.includes("/auth/") || url.pathname.includes("/rest/") || url.pathname.includes("/functions/") || url.pathname.includes("/storage/") || url.pathname.includes("/realtime/")) return;
  event.respondWith(fetch(request).then((response) => {
    if (response.ok && (isAppNavigation || STATIC_FILES.some((path) => url.pathname.endsWith(path)))) {
      const copy = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
    }
    return response;
  }).catch(() => caches.match(request).then((cached) => cached || (request.mode === "navigate" ? caches.match("./index.html") : Response.error()))));
});
