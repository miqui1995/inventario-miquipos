// Service worker: app usable sin internet (archivos propios + librerías + modelo de IA en caché)
const VERSION = "inv-pos-v8";
const SHELL = ["./", "index.html", "app.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
const CDN = ["unpkg.com", "cdn.jsdelivr.net", "staticimgly.com"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k.startsWith("inv-pos-") && k !== VERSION && k !== VERSION + "-cdn" && !k.endsWith("-cdn")).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Librerías y modelo de quitar fondo: caché primero (no cambian). Se conserva entre versiones.
  if (CDN.some((h) => url.hostname.endsWith(h))) {
    e.respondWith(caches.open("inv-pos-cdn").then(async (c) => {
      const hit = await c.match(e.request); if (hit) return hit;
      const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r;
    }));
    return;
  }
  // Archivos propios: siempre la versión más nueva de la red (sin caché HTTP); caché solo sin internet
  if (url.origin === location.origin && !url.pathname.includes("/api/")) {
    e.respondWith(fetch(e.request, { cache: "no-cache" })
      .then((r) => { const cp = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, cp)); return r; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("index.html"))));
  }
});
