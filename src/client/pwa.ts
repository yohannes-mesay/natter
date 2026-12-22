import type { SharedItem } from "@/lib/share";

/** Browser-side half of the installable app: the service worker, and anything left for us by "Share to Natter". */

const SHARE_CACHE = "natter-share";
const PAGES_CACHE = "natter-pages";
const PENDING = "/__pending-share";
const SHARE_MAX_AGE_MS = 10 * 60 * 1000;

export function registerServiceWorker() {
  if (process.env.NODE_ENV !== "production") return; // a worker would only confuse hot-reloading
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => undefined);
}

const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 30_000) : undefined);

/** Returns what was shared to the app (once), or null. Stale leftovers are thrown away. */
export async function takePendingShare(): Promise<SharedItem | null> {
  if (typeof caches === "undefined") return null;
  try {
    const cache = await caches.open(SHARE_CACHE);
    const hit = await cache.match(PENDING);
    if (!hit) return null;
    await cache.delete(PENDING);
    const data: unknown = await hit.json();
    if (!data || typeof data !== "object") return null;
    const d = data as Record<string, unknown>;
    if (typeof d.at !== "number" || Date.now() - d.at > SHARE_MAX_AGE_MS) return null;
    return { title: text(d.title), text: text(d.text), url: text(d.url) };
  } catch {
    return null;
  }
}

/** On sign-out, don't leave the stored write screen or any unclaimed shared words on the device. */
export async function forgetCachedPages(): Promise<void> {
  if (typeof caches === "undefined") return;
  await Promise.allSettled([caches.delete(PAGES_CACHE), caches.delete(SHARE_CACHE)]);
}
