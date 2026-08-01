const CACHE_NAME = "decimen-receiver-v2.3";
const CACHE_PREFIX = "decimen-receiver-";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "CACHE_URLS" || !Array.isArray(event.data.urls)) return;
  const replyPort = event.ports[0];
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      let cached = 0;
      let failed = 0;
      const urls = [...new Set(event.data.urls)].filter((value) => {
        try {
          return new URL(value).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      await Promise.all(
        urls.map(async (url) => {
          const existing = await cache.match(url, { ignoreSearch: true });
          if (existing) {
            cached++;
            return;
          }
          try {
            const response = await fetch(url, { cache: "reload" });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await cache.put(url, response);
            cached++;
          } catch {
            failed++;
          }
        }),
      );
      replyPort?.postMessage({ ok: failed === 0, cached, failed });
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      // Built JS/CSS/WASM filenames contain content hashes. Cache-first makes
      // offline startup immediate; a new HTML page points at new hashes.
      if (request.mode !== "navigate") {
        const cachedAsset = await caches.match(request, { ignoreSearch: true });
        if (cachedAsset) return cachedAsset;
      }
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      } catch (error) {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === "navigate") {
          const fallback = await caches.match(new URL("./", self.location.href).href, {
            ignoreSearch: true,
          });
          if (fallback) return fallback;
        }
        throw error;
      }
    })(),
  );
});
