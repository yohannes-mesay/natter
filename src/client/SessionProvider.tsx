"use client";

import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { AuthedState, SessionState } from "@/lib/session-state";
import { ApiFailure, EVT_LOCKED, EVT_SIGNED_OUT, api } from "./api";
import { clearNotes } from "./notes-store";
import { drainOutbox } from "./notes-sync";
import { outboxCount } from "./outbox";
import { forgetCachedPages } from "./pwa";

/**
 * The browser's half of the two security levels.
 *
 *  - Tracks real activity (typing, pen writing, tapping, scrolling) and tells the server at most every 45 s.
 *    Only this counts: saves and retries that run by themselves never keep the lock open.
 *  - Asks the SERVER whether the lock has closed. The server decides, not this device's clock.
 *  - Covers the screen the moment the app is hidden (the phone's app switcher shows nothing).
 *  - Wipes the decrypted page list from memory when the lock closes.
 */

export type UnlockResult =
  | { ok: true }
  | { ok: false; error: "wrong"; attemptsLeft: number }
  | { ok: false; error: "signed_out" | "network" };

interface SessionContextValue {
  state: AuthedState;
  locked: boolean;
  /** Increments every time the lock opens, so views can reload their data. */
  unlockEpoch: number;
  unlock: (pin: string) => Promise<UnlockResult>;
  /** Opens the lock with the phone's fingerprint. "unavailable" = none was ever added; "cancelled" = not done (use the PIN). */
  unlockWithFingerprint: () => Promise<"ok" | "unavailable" | "cancelled">;
  lockNow: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Run something just before the lock closes (editors use this to save). Returns an unsubscribe. */
  onBeforeLock: (fn: () => Promise<unknown> | unknown) => () => void;
}

const Ctx = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession must be used inside <SessionProvider>");
  return v;
}

/** With the default 20-minute lock this is 45 s and 5 s; shorter locks are checked proportionally more often. */
function pingEveryMs(idleMs: number): number {
  return Math.max(400, Math.min(45_000, Math.floor(idleMs / 3)));
}
function tickMs(idleMs: number): number {
  return Math.max(200, Math.min(5_000, Math.floor(idleMs / 8)));
}

function deadlineOf(s: AuthedState): number {
  if (s.locked || !s.unlockedUntil) return 0;
  // Use the server's clock for the span, so a wrong device clock can't skew the lock.
  return Date.now() + (Date.parse(s.unlockedUntil) - Date.parse(s.serverNow));
}

export function SessionProvider({ initial, children }: { initial: AuthedState; children: React.ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<AuthedState>(initial);
  const [locked, setLocked] = useState(initial.locked);
  const [unlockEpoch, setUnlockEpoch] = useState(0);
  const [covered, setCovered] = useState(false);

  const lockedRef = useRef(locked);
  const deadline = useRef(deadlineOf(initial));
  const dirty = useRef(false);
  const lastPing = useRef(0);
  const beforeLock = useRef(new Set<() => Promise<unknown> | unknown>());
  const pingEvery = pingEveryMs(initial.idleMs);
  const tickEvery = tickMs(initial.idleMs);

  const goLocked = useCallback(async () => {
    if (lockedRef.current) return;
    lockedRef.current = true; // stop other triggers from running this twice
    // Let open editors put their words in the outbox before everything is hidden.
    await Promise.race([
      Promise.allSettled([...beforeLock.current].map((fn) => fn())),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
    clearNotes();
    setLocked(true);
  }, []);

  const apply = useCallback(
    (next: SessionState) => {
      if (!next.authenticated) {
        clearNotes();
        void forgetCachedPages();
        router.replace("/login");
        return;
      }
      setState(next);
      deadline.current = deadlineOf(next);
      if (next.locked) {
        void goLocked();
      } else if (lockedRef.current) {
        lockedRef.current = false;
        setLocked(false);
        setUnlockEpoch((n) => n + 1);
      }
    },
    [router, goLocked],
  );

  const refresh = useCallback(async () => {
    try {
      apply(await api<SessionState>("GET", "/api/session"));
    } catch {
      // Offline: privacy first. If the lock should have closed by our own clock, close it.
      if (!lockedRef.current && Date.now() >= deadline.current) void goLocked();
    }
  }, [apply, goLocked]);

  // ── activity → keeps the lock open ──
  useEffect(() => {
    const mark = () => {
      dirty.current = true;
    };
    // "input" covers words that arrive without a key press: S-Pen handwriting, dictation, autocorrect.
    const events = ["keydown", "pointerdown", "touchstart", "wheel", "scroll", "input", "compositionend"] as const;
    events.forEach((e) => window.addEventListener(e, mark, { passive: true, capture: true }));
    // The S-Pen hovering over the page while you think also means you're there.
    const markPen = (e: PointerEvent) => {
      if (e.pointerType === "pen") dirty.current = true;
    };
    window.addEventListener("pointermove", markPen, { passive: true, capture: true });

    const tick = async () => {
      if (lockedRef.current) return;
      const now = Date.now();
      if (dirty.current && now - lastPing.current > pingEvery) {
        dirty.current = false;
        lastPing.current = now;
        try {
          apply(await api<SessionState>("POST", "/api/session/ping", { activity: true }));
        } catch {
          /* offline: the local deadline below still applies */
        }
      } else if (now >= deadline.current) {
        await refresh(); // the server decides whether it really is time
      }
    };
    const timer = setInterval(() => void tick(), tickEvery);
    return () => {
      events.forEach((e) => window.removeEventListener(e, mark, { capture: true }));
      window.removeEventListener("pointermove", markPen, { capture: true });
      clearInterval(timer);
    };
  }, [apply, refresh, pingEvery, tickEvery]);

  // ── hiding the app: cover now, re-check the lock when it comes back ──
  useEffect(() => {
    const onVisibility = async () => {
      if (document.visibilityState === "hidden") {
        setCovered(true);
      } else {
        await refresh();
        setCovered(false);
        void drainOutbox();
      }
    };
    const onPageHide = () => setCovered(true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [refresh]);

  // ── the server says "locked" or "signed out" ──
  useEffect(() => {
    const onLocked = () => void goLocked();
    const onSignedOut = () => {
      clearNotes();
      void forgetCachedPages();
      router.replace("/login");
    };
    window.addEventListener(EVT_LOCKED, onLocked);
    window.addEventListener(EVT_SIGNED_OUT, onSignedOut);
    return () => {
      window.removeEventListener(EVT_LOCKED, onLocked);
      window.removeEventListener(EVT_SIGNED_OUT, onSignedOut);
    };
  }, [goLocked, router]);

  // ── unsent words: try again on start, when the network returns, and every so often ──
  useEffect(() => {
    void drainOutbox();
    const onOnline = () => void drainOutbox();
    window.addEventListener("online", onOnline);
    const timer = setInterval(async () => {
      if ((await outboxCount()) > 0) void drainOutbox();
    }, 20_000);
    return () => {
      window.removeEventListener("online", onOnline);
      clearInterval(timer);
    };
  }, []);

  const unlock = useCallback<SessionContextValue["unlock"]>(
    async (pin) => {
      try {
        apply(await api<SessionState>("POST", "/api/session/unlock", { body: { pin } }));
        dirty.current = false;
        lastPing.current = Date.now();
        void drainOutbox();
        return { ok: true };
      } catch (e) {
        if (e instanceof ApiFailure) {
          if (e.code === "wrong_pin") return { ok: false, error: "wrong", attemptsLeft: e.data?.attemptsLeft ?? 0 };
          if (e.status === 401) {
            clearNotes();
            void forgetCachedPages();
            router.replace("/login?reason=pin");
            return { ok: false, error: "signed_out" };
          }
        }
        return { ok: false, error: "network" };
      }
    },
    [apply, router],
  );

  const unlockWithFingerprint = useCallback<SessionContextValue["unlockWithFingerprint"]>(async () => {
    try {
      const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>("POST", "/api/session/unlock/passkey/options");
      const response = await startAuthentication({ optionsJSON });
      apply(await api<SessionState>("POST", "/api/session/unlock/passkey/verify", { body: { response } }));
      dirty.current = false;
      lastPing.current = Date.now();
      void drainOutbox();
      return "ok";
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "no_passkey") return "unavailable";
      return "cancelled"; // the person dismissed the prompt, the sensor failed, or we're offline: the PIN pad is still there
    }
  }, [apply]);

  const lockNow = useCallback(async () => {
    await Promise.allSettled([...beforeLock.current].map((fn) => fn()));
    try {
      await api("POST", "/api/session/lock");
    } catch {
      /* even if this fails, hide everything on this device */
    }
    lockedRef.current = false; // so goLocked runs its full routine
    await goLocked();
  }, [goLocked]);

  const signOut = useCallback(async () => {
    await Promise.allSettled([...beforeLock.current].map((fn) => fn()));
    await api("POST", "/api/logout").catch(() => undefined);
    clearNotes();
    void forgetCachedPages();
    router.replace("/login");
    router.refresh();
  }, [router]);

  const onBeforeLock = useCallback<SessionContextValue["onBeforeLock"]>((fn) => {
    beforeLock.current.add(fn);
    return () => void beforeLock.current.delete(fn);
  }, []);

  const value = useMemo<SessionContextValue>(
    () => ({ state, locked, unlockEpoch, unlock, unlockWithFingerprint, lockNow, signOut, onBeforeLock }),
    [state, locked, unlockEpoch, unlock, unlockWithFingerprint, lockNow, signOut, onBeforeLock],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {covered && (
        <div className="cover" aria-hidden="true">
          Natter
        </div>
      )}
    </Ctx.Provider>
  );
}
