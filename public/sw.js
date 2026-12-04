const CACHE_NAME = "quizsprint-shell-v3";
const DATA_CACHE = "quizsprint-data-v1";
const SHELL_ASSETS = ["/", "/index.html", "/favicon.svg", "/logo.svg", "/manifest.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE_NAME && k !== DATA_CACHE).map((k) => caches.delete(k))
    ))
  );
  self.clients.claim();
});

self.addEventListener("message", (event) => {
  if (event.data === "CLEAR_DATA_CACHE") {
    event.waitUntil(caches.delete(DATA_CACHE).catch(() => {}));
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isBankRead = /^\/api\/(banks|subjects)$/.test(url.pathname) || /^\/api\/banks\/[^/]+\/questions$/.test(url.pathname);
  const isStatic = !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/uploads/");
  if (!isBankRead && !isStatic) return;
  if (isBankRead && request.headers.has("X-Bank-Password")) return;

  const bucket = isBankRead ? DATA_CACHE : CACHE_NAME;
  event.respondWith(
    fetch(request)
      .then((res) => {
        const cc = String(res?.headers?.get("cache-control") || "").toLowerCase();
        const allowCache = res && res.ok && res.status === 200 && (!isBankRead || (!cc.includes("no-store") && !cc.includes("private")));
        if (allowCache) {
          const cloned = res.clone();
          caches.open(bucket).then((c) => c.put(request, cloned)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(request).then((hit) => hit || (request.mode === "navigate" ? caches.match("/index.html") : (isStatic ? Response.error() : new Response(JSON.stringify({ code: 503, msg: "当前处于离线状态且暂无缓存" }), { status: 503, headers: { "Content-Type": "application/json" } })))))
  );
});
