"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fingerprintSupported } from "@/client/passkey";
import { useSession } from "@/client/SessionProvider";
import { Icon } from "./Icon";

/**
 * Level 2: the PIN pad. It opens the moment the last digit is typed, so a 2-digit PIN is two taps.
 * Works with the on-screen keys and with a real keyboard.
 */
export function LockScreen({ modal = false, onClose }: { modal?: boolean; onClose?: () => void }) {
  const { state, unlock, unlockWithFingerprint, signOut } = useSession();
  const length = state.pinLength;
  const [digits, setDigits] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const busy = useRef(false);

  // "Sign out" ends the multi-day sign-in, and it sits next to the 0: make it take a deliberate second tap.
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  useEffect(() => {
    if (!confirmSignOut) return;
    const t = setTimeout(() => setConfirmSignOut(false), 3500);
    return () => clearTimeout(t);
  }, [confirmSignOut]);

  // Fingerprint: asked for once when this screen appears. The PIN pad is always there as well.
  const [fingerprint, setFingerprint] = useState(false);
  const asked = useRef(false);
  const tryFingerprint = useCallback(async () => {
    const result = await unlockWithFingerprint();
    setFingerprint(result !== "unavailable");
  }, [unlockWithFingerprint]);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void fingerprintSupported().then((ok) => {
      if (ok) void tryFingerprint();
    });
  }, [tryFingerprint]);

  const submit = useCallback(
    async (pin: string) => {
      if (busy.current) return;
      busy.current = true;
      const result = await unlock(pin);
      busy.current = false;
      if (result.ok) return; // the provider opens the lock and this screen goes away
      setDigits("");
      setShaking(true);
      setTimeout(() => setShaking(false), 400);
      if (result.error === "wrong") {
        setMessage(result.attemptsLeft === 1 ? "Wrong PIN. One try left before you'd need your password." : `Wrong PIN. ${result.attemptsLeft} tries left.`);
      } else if (result.error === "network") {
        setMessage("Can't reach the server. Check your connection.");
      }
    },
    [unlock],
  );

  const press = useCallback(
    (d: string) => {
      if (busy.current) return;
      setMessage(null);
      setDigits((prev) => {
        if (prev.length >= length) return prev;
        const next = prev + d;
        if (next.length === length) setTimeout(() => void submit(next), 60);
        return next;
      });
    },
    [length, submit],
  );

  const back = useCallback(() => {
    if (!busy.current) setDigits((p) => p.slice(0, -1));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") back();
      else if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press, back, onClose]);

  return (
    <div className={`lockscreen${modal ? " modal" : ""}`} role="dialog" aria-modal="true" aria-label="Locked">
      <div className={`card${shaking ? " shake" : ""}`}>
        <Icon name="lock" width={28} height={28} />
        <h1>Locked</h1>
        <p className="lede">
          Enter your PIN to read your pages.
        </p>

        <div className="dots" aria-label={`${digits.length} of ${length} digits entered`}>
          {Array.from({ length }, (_, i) => (
            <span key={i} className="dot" data-on={i < digits.length} />
          ))}
        </div>
        <div className="error" role="alert">
          {message}
        </div>

        <div className="keys">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button key={d} type="button" className="key" onClick={() => press(d)} aria-label={d}>
              {d}
            </button>
          ))}
          <button
            type="button"
            className="key fn"
            onClick={() => (confirmSignOut ? void signOut() : setConfirmSignOut(true))}
            aria-label={confirmSignOut ? "Confirm sign out" : "Sign out"}
          >
            {confirmSignOut ? "Tap again" : "Sign out"}
          </button>
          <button type="button" className="key" onClick={() => press("0")} aria-label="0">
            0
          </button>
          <button type="button" className="key fn" onClick={back} aria-label="Delete last digit">
            <Icon name="backspace" width={24} height={24} />
          </button>
        </div>

        {fingerprint ? (
          <button type="button" className="btn" onClick={() => void tryFingerprint()}>
            Use fingerprint
          </button>
        ) : null}

        {modal && onClose ? (
          <button type="button" className="btn quiet" onClick={onClose}>
            Keep writing without unlocking
          </button>
        ) : null}
      </div>
    </div>
  );
}
