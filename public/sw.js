/*
 * Natter's service worker. It does three small jobs and nothing else:
 *
 *   1. Keeps the app's own code (scripts, fonts, icons) so it starts quickly and offline.
 *   2. Keeps one copy of the write screen, so you can open the app with no signal and still write.
 *   3. Catches "Share to Natter" from Android and holds the shared words for a moment on this device.
 *
 * It NEVER stores API responses or notes. Anything you write goes through the encrypted outbox in the page.
 */
const STATIC = "natter-static-v1";
const PAGES = "natter-pages";
const SHARE = "natter-share";
const PENDING = "/__pending-share";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("natter-static-") && key !== STATIC) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.method === "POST" && url.pathname === "/share") {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== "GET") return;
  if (url.pathname.startsWith("/api/")) return; // never touch API traffic

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(req));
    return;
  }
  if (req.mode === "navigate" && url.pathname === "/") {
    event.respondWith(writeScreen(req, event));
  }
});

async function cacheFirst(req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

// Network first, so you always get the real, current screen when you are online.
async function writeScreen(req, event) {
  try {
    const res = await fetch(req);
    // A signed-out visitor is redirected to /login; only keep a real, signed-in page.
    if (res.ok && res.type === "basic" && !res.redirected) {
      const copy = res.clone();
      event.waitUntil(caches.open(PAGES).then((c) => c.put("/", copy)));
    }
    return res;
  } catch {
    const cached = await (await caches.open(PAGES)).match("/");
    if (cached) return cached;
    return new Response(
      "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Natter</title>" +
        "<body style='font:18px/1.5 Georgia,serif;margin:3rem 1.5rem'><p>Natter can't open without a connection the first time. Try again when you are online.</p>",
      { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
}

// Android hands the shared words over as a POST. Keep them here (never in a URL, never sent to the server),
// and send the person to the write screen, which turns them into a new page.
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const pick = (k) => (typeof form.get(k) === "string" ? form.get(k).slice(0, 30000) : "");
    const item = { title: pick("title"), text: pick("text"), url: pick("url"), at: Date.now() };
    const cache = await caches.open(SHARE);
    await cache.put(PENDING, new Response(JSON.stringify(item), { headers: { "content-type": "application/json" } }));
  } catch {
    /* nothing usable was shared; just open the app */
  }
  return Response.redirect("/?shared=1", 303);
}
