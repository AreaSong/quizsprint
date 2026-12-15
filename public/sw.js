const CACHE_NAME = "quizsprint-shell-v4";
const SHELL_ASSETS = ["/", "/index.html", "/theme-boot.js", "/favicon.svg", "/logo.svg", "/manifest.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // 早期缓存可能含登录态数据，切换版本时清理 QuizSprint 自己的旧缓存。
    await Promise.all(keys.filter((key) => key.startsWith("quizsprint-") && key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const shellPage = SHELL_ASSETS.includes(url.pathname) || url.pathname === "/admin";
  const codeAsset = /^\/(?:css\/[^/]+\.css|js\/.+\.js|exam-parse\.js|theme-boot\.js)$/.test(url.pathname);
  if (!shellPage && !codeAsset) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    try {
      const response = await fetch(request);
      const policy = response.headers.get("cache-control") || "";
      if (response.ok && !/no-store|private/i.test(policy)) await cache?.put(request, response.clone()).catch(() => {});
      return response;
    } catch {
      if (cache) {
        const hit = await cache.match(request) || (request.mode === "navigate" && await cache.match("/index.html"));
        if (hit) return hit;
      }
      return Response.error();
    }
  })());
});
