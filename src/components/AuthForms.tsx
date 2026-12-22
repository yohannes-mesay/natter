"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, describeError } from "@/client/api";

/** How likely a stranger holding your signed-in phone is to guess the PIN, in plain words. */
export function pinRisk(length: number, attempts: number): string {
  if (length < 2) return "";
  const chance = Math.min(1, attempts / 10 ** length);
  const pct = chance * 100;
  const shown = pct >= 1 ? `${Math.round(pct)}%` : `${pct.toPrecision(1)}%`;
  return `${length} digits means ${(10 ** length).toLocaleString()} possible PINs. After ${attempts} wrong guesses the app signs out, so a stranger who picks up your phone while it's locked has about a ${shown} chance of getting in. Longer PINs make that smaller; it's your call.`;
}

function done(router: ReturnType<typeof useRouter>) {
  router.replace("/");
  router.refresh();
}

export function LoginForm({ reason }: { reason?: "pin" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const f = new FormData(e.currentTarget);
    try {
      await api("POST", "/api/login", { body: { username: f.get("username"), password: f.get("password") } });
      done(router);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <div className="center">
      <form className="card" onSubmit={submit}>
        <h1>Natter</h1>
        <p className="lede">Your private notebook.</p>
        {reason === "pin" ? <p className="notice warn">Signed out after too many wrong PINs. Sign in with your password.</p> : null}
        <div className="field">
          <label htmlFor="username">Username</label>
          <input id="username" name="username" className="input" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required autoFocus />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" className="input" autoComplete="current-password" required />
        </div>
        <div className="error" role="alert">
          {error}
        </div>
        <div className="stack">
          <button className="btn primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <Link href="/recover" className="btn quiet">
            Forgot your password?
          </Link>
        </div>
      </form>
    </div>
  );
}

export function SetupForm({ pinMaxAttempts, keyVersion }: { pinMaxAttempts: number; keyVersion: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pin, setPin] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [savedCodes, setSavedCodes] = useState(false);
  const [savedKey, setSavedKey] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get("password") !== f.get("password2")) return setError("The two passwords don't match.");
    if (f.get("pin") !== f.get("pin2")) return setError("The two PINs don't match.");
    setBusy(true);
    setError("");
    try {
      const res = await api<{ recoveryCodes: string[] }>("POST", "/api/setup", {
        body: { token: f.get("token"), username: f.get("username"), password: f.get("password"), pin: f.get("pin") },
      });
      setCodes(res.recoveryCodes);
    } catch (err) {
      setError(describeError(err));
    }
    setBusy(false);
  }

  if (codes) {
    const text = `Natter recovery codes\nEach works once. Keep them somewhere safe, like a password manager.\n\n${codes.join("\n")}\n`;
    const download = () => {
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "natter-recovery-codes.txt";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    return (
      <div className="center">
        <div className="card wide">
          <h1>Save these two things</h1>
          <p className="lede">You&apos;re set up and signed in. Before you start, keep these safe. They&apos;re how you get back in if something goes wrong.</p>

          <h2 className="month">1 · Recovery codes</h2>
          <p>If you forget your password, one of these resets it. Each works once. They&apos;re shown only now.</p>
          <div className="codes">
            {codes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <div className="row">
            <button type="button" className="btn small" onClick={() => void navigator.clipboard.writeText(codes.join("\n"))}>
              Copy
            </button>
            <button type="button" className="btn small" onClick={download}>
              Download .txt
            </button>
          </div>

          <h2 className="month">2 · The encryption key</h2>
          <p>
            Your pages are encrypted with key <strong>#{keyVersion}</strong>, stored in your server&apos;s settings as <code>NOTES_KEYS</code>.{" "}
            <strong>If that setting is ever lost or changed, your pages can never be read again.</strong> Not even with a recovery code. Copy it into your password manager now.
          </p>

          <label className="check">
            <input type="checkbox" checked={savedCodes} onChange={(e) => setSavedCodes(e.target.checked)} />I saved my recovery codes.
          </label>
          <label className="check">
            <input type="checkbox" checked={savedKey} onChange={(e) => setSavedKey(e.target.checked)} />I saved a copy of NOTES_KEYS in my password manager.
          </label>
          <button className="btn primary" disabled={!savedCodes || !savedKey} onClick={() => done(router)}>
            Start writing
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="center">
      <form className="card wide" onSubmit={submit}>
        <h1>Welcome to Natter</h1>
        <p className="lede">Create the one account for this notebook.</p>
        <div className="field">
          <label htmlFor="token">Setup token</label>
          <input id="token" name="token" className="input" autoComplete="off" required autoCapitalize="none" spellCheck={false} />
          <span className="hint">The SETUP_TOKEN from your server&apos;s settings. It stops strangers from claiming a fresh install.</span>
        </div>
        <div className="field">
          <label htmlFor="username">Username</label>
          <input id="username" name="username" className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3} />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" className="input" autoComplete="new-password" required minLength={10} />
          <span className="hint">Level 1. Keeps you signed in on this device for weeks. 10+ characters; a few random words works well.</span>
        </div>
        <div className="field">
          <label htmlFor="password2">Password again</label>
          <input id="password2" name="password2" type="password" className="input" autoComplete="new-password" required />
        </div>
        <div className="field">
          <label htmlFor="pin">Lock PIN</label>
          <input id="pin" name="pin" className="input" inputMode="numeric" pattern="[0-9]{2,8}" minLength={2} maxLength={8} autoComplete="off" required value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
          <span className="hint">Level 2. 2–8 digits. The app locks after 20 minutes of no activity and this opens it.</span>
          {pin.length >= 2 ? <span className="hint">{pinRisk(pin.length, pinMaxAttempts)}</span> : null}
        </div>
        <div className="field">
          <label htmlFor="pin2">PIN again</label>
          <input id="pin2" name="pin2" className="input" inputMode="numeric" pattern="[0-9]{2,8}" maxLength={8} autoComplete="off" required />
        </div>
        <div className="error" role="alert">
          {error}
        </div>
        <button className="btn primary" disabled={busy}>
          {busy ? "Setting up…" : "Create my notebook"}
        </button>
      </form>
    </div>
  );
}

export function RecoverForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get("password") !== f.get("password2")) return setError("The two passwords don't match.");
    setBusy(true);
    setError("");
    const newPin = String(f.get("pin") ?? "");
    try {
      await api("POST", "/api/recover", {
        body: { username: f.get("username"), code: f.get("code"), newPassword: f.get("password"), ...(newPin ? { newPin } : {}) },
      });
      done(router);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <div className="center">
      <form className="card" onSubmit={submit}>
        <h1>Reset your password</h1>
        <p className="lede">Use one of your recovery codes. Each works once, and signs out every other device.</p>
        <div className="field">
          <label htmlFor="username">Username</label>
          <input id="username" name="username" className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} required />
        </div>
        <div className="field">
          <label htmlFor="code">Recovery code</label>
          <input id="code" name="code" className="input" autoComplete="off" autoCapitalize="characters" spellCheck={false} required placeholder="XXXXX-XXXXX" />
        </div>
        <div className="field">
          <label htmlFor="password">New password</label>
          <input id="password" name="password" type="password" className="input" autoComplete="new-password" required minLength={10} />
        </div>
        <div className="field">
          <label htmlFor="password2">New password again</label>
          <input id="password2" name="password2" type="password" className="input" autoComplete="new-password" required />
        </div>
        <div className="field">
          <label htmlFor="pin">New PIN (optional)</label>
          <input id="pin" name="pin" className="input" inputMode="numeric" pattern="[0-9]{2,8}" maxLength={8} autoComplete="off" />
          <span className="hint">Leave empty to keep your current PIN.</span>
        </div>
        <div className="error" role="alert">
          {error}
        </div>
        <div className="stack">
          <button className="btn primary" disabled={busy}>
            {busy ? "Resetting…" : "Reset password"}
          </button>
          <Link href="/login" className="btn quiet">
            Back to sign in
          </Link>
        </div>
      </form>
    </div>
  );
}
