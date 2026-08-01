import decodeWorkerUrl from "./worker.ts?worker&url";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

export { decodeWorkerUrl };

interface CacheReply {
  ok: boolean;
  cached: number;
  failed: number;
}

function sameOriginUrl(value: string): string | null {
  try {
    const url = new URL(value, location.href);
    if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function requestOfflineCache(worker: ServiceWorker, urls: string[]): Promise<CacheReply> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => reject(new Error("offline cache timed out")), 20_000);
    channel.port1.onmessage = (event: MessageEvent<CacheReply>) => {
      window.clearTimeout(timeout);
      resolve(event.data);
    };
    worker.postMessage({ type: "CACHE_URLS", urls }, [channel.port2]);
  });
}

function requiredOfflineUrls(): string[] {
  const resources = performance
    .getEntriesByType("resource")
    .map((entry) => sameOriginUrl(entry.name))
    .filter((url): url is string => url !== null);
  return [
    location.href,
    new URL("./", location.href).href,
    new URL("./index.html", location.href).href,
    new URL("./manifest.webmanifest", location.href).href,
    new URL("./icon.svg", location.href).href,
    decodeWorkerUrl,
    wasmUrl,
    ...resources,
  ]
    .map(sameOriginUrl)
    .filter((url): url is string => url !== null);
}

export async function prepareOfflineReceiver(status: HTMLElement): Promise<void> {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    status.textContent = "离线模式不可用（需要 HTTPS） / Offline mode needs HTTPS";
    status.classList.add("error");
    return;
  }

  status.textContent =
    "接收页面已可用，正在后台确认离线缓存 / Receiver usable; checking offline cache in background…";

  const controller = navigator.serviceWorker.controller;
  if (controller) {
    // A controlled page has already loaded through the installed receiver.
    // Report readiness immediately; update checks must never delay offline use.
    status.textContent = "离线接收正在运行 / Offline receiver active";
    status.classList.add("ok");
    void navigator.serviceWorker
      .getRegistration("./")
      .then((registration) => registration?.update())
      .catch(() => undefined);
    void requestOfflineCache(controller, [...new Set(requiredOfflineUrls())])
      .then((reply) => {
        if (reply.ok) {
          status.textContent = `离线接收已就绪 / Offline receiver ready · ${reply.cached} files cached`;
        }
      })
      .catch(() => undefined);
    return;
  }

  try {
    const existing = await navigator.serviceWorker.getRegistration("./");
    const registration =
      existing ?? (await navigator.serviceWorker.register("./sw.js", { scope: "./" }));
    // Refresh in the background when online; do not make offline startup wait
    // for a network timeout when an installed receiver already exists.
    if (existing) void existing.update().catch(() => undefined);
    await navigator.serviceWorker.ready;
    const worker = registration.active;
    if (!worker) throw new Error("service worker is not active");

    const reply = await requestOfflineCache(worker, [...new Set(requiredOfflineUrls())]);
    if (!reply.ok) throw new Error(`${reply.failed} resources could not be cached`);
    status.textContent = `离线接收已就绪 / Offline receiver ready · ${reply.cached} files cached`;
    status.classList.add("ok");
  } catch (error) {
    status.textContent = `离线缓存失败 / Offline cache failed: ${
      error instanceof Error ? error.message : String(error)
    }`;
    status.classList.add("error");
  }
}
