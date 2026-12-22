"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ApiFailure, api, describeError } from "@/client/api";
import { addFingerprint, fingerprintSupported, type Passkey } from "@/client/passkey";
import { setPrefs, usePrefs } from "@/client/prefs";
import { loadNotes } from "@/client/notes-store";
import { restoreFromBackup } from "@/client/restore";
import { useSession } from "@/client/SessionProvider";
import { AppFrame, TopBar, Toolbar } from "./Chrome";
import { pinRisk } from "./AuthForms";
import { LockScreen } from "./LockScreen";
import { PenCheck } from "./PenCheck";

interface Device {
  id: string;
  label: string;
  signedInAt: string;
  lastSeenAt: string;
  current: boolean;
}

export function SettingsView({ pinMaxAttempts }: { pinMaxAttempts: number }) {
  const { locked, state, lockNow, signOut } = useSession();
  const prefs = usePrefs();
  if (locked) return <LockScreen />;

  return (
    <AppFrame>
      <TopBar>Settings</TopBar>
      <div className="settings">
        <section>
          <h2>Writing</h2>
          <label className="toggle">
            <span>
              Ruled lines<small>Faint notebook lines behind your words.</small>
            </span>
            <input type="checkbox" checked={prefs.ruled} onChange={(e) => setPrefs({ ruled: e.target.checked })} />
          </label>
          <label className="toggle">
            <span>
              Gentle prompt<small>A line of text on blank pages. Off by default.</small>
            </span>
            <input type="checkbox" checked={prefs.prompts} onChange={(e) => setPrefs({ prompts: e.target.checked })} />
          </label>
          <label className="toggle">
            <span>
              Spellcheck
              <small>Off by default. If your browser&apos;s &ldquo;enhanced spellcheck&rdquo; is on, it sends what you type to Google or Microsoft.</small>
            </span>
            <input type="checkbox" checked={prefs.spellcheck} onChange={(e) => setPrefs({ spellcheck: e.target.checked })} />
          </label>
          <label className="toggle">
            <span>Theme</span>
            <select value={prefs.theme} onChange={(e) => setPrefs({ theme: e.target.value as typeof prefs.theme })} aria-label="Theme">
              <option value="system">Match my device</option>
              <option value="light">Paper</option>
              <option value="dark">Night ink</option>
            </select>
          </label>
        </section>

        <section>
          <h2>Writing with the S-Pen</h2>
          <label className="toggle">
            <span>
              Keep pen writing on one line
              <small>When a sentence reaches the edge and you carry on on the next row, it continues as one line. For a new line, tap ↵ in the bottom bar or Enter on Samsung&apos;s handwriting toolbar.</small>
            </span>
            <input type="checkbox" checked={prefs.penFlow} onChange={(e) => setPrefs({ penFlow: e.target.checked })} />
          </label>
          <details className="fold">
            <summary>How to write on the page with the pen</summary>
            <ul className="tips">
              <li>
                Turn on <strong>S Pen to text</strong>: phone Settings → Advanced features → S Pen → S Pen to text. Then simply write on the page; it becomes typed words.
              </li>
              <li>Write anywhere on the empty part of the page; there&apos;s always room below your last line.</li>
              <li>Scratch out words to delete them. Samsung shows its other gestures if you press and hold &ldquo;Use handwriting gestures&rdquo; in its handwriting settings.</li>
              <li>Joined two lines you meant to keep apart? Put the cursor between them and tap ↵.</li>
            </ul>
          </details>
          <details className="fold">
            <summary>Pen check (if writing doesn&apos;t behave)</summary>
            <PenCheck />
          </details>
        </section>

        <section>
          <h2>Lock</h2>
          <p>
            The app locks after <strong>{describeDuration(state.idleMs)}</strong> of no activity, and the server enforces it. You stay signed in; your {state.pinLength}-digit PIN opens it again. While it&apos;s locked you can still write new pages.
          </p>
          <button type="button" className="btn" onClick={() => void lockNow()}>
            Lock now
          </button>
          <Fingerprint />
          <ChangePin attempts={pinMaxAttempts} />
        </section>

        <section>
          <h2>Account</h2>
          <ChangePassword />
          <RecoveryCodes />
        </section>

        <section>
          <h2>Devices</h2>
          <Devices />
        </section>

        <section>
          <h2>Backup &amp; trash</h2>
          <p>Your real backup is a file you keep yourself. It holds all your pages as readable text, so keep it somewhere private, and delete copies you don&apos;t need.</p>
          <Download />
          <p>
            <Link className="btn" href="/trash">
              Trash
            </Link>
          </p>
          <Restore />
        </section>

        <section>
          <h2>Signed in as {state.username}</h2>
          <p>Signing out removes this device&apos;s access. Unsent words stay on this device until you sign in again.</p>
          <button type="button" className="btn danger" onClick={() => void signOut()}>
            Sign out of this device
          </button>
        </section>
      </div>
      <Toolbar current="none" />
    </AppFrame>
  );
}

function describeDuration(ms: number): string {
  if (ms < 60_000) {
    const s = Math.max(1, Math.round(ms / 1000));
    return `${s} ${s === 1 ? "second" : "seconds"}`;
  }
  const m = Math.round(ms / 60_000);
  return `${m} ${m === 1 ? "minute" : "minutes"}`;
}

function useFormState() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  return { busy, setBusy, message, setMessage };
}

function Message({ m }: { m: { text: string; ok: boolean } | null }) {
  return m ? (
    <div className={m.ok ? "notice" : "error"} role={m.ok ? "status" : "alert"}>
      {m.text}
    </div>
  ) : (
    <div className="error" />
  );
}

function Fingerprint() {
  const f = useFormState();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [keys, setKeys] = useState<Passkey[] | null>(null);

  const load = useCallback(async () => {
    try {
      setKeys((await api<{ passkeys: Passkey[] }>("GET", "/api/passkeys", { activity: true })).passkeys);
    } catch {
      setKeys([]);
    }
  }, []);
  useEffect(() => {
    void fingerprintSupported().then(setSupported);
    void load();
  }, [load]);

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    f.setBusy(true);
    f.setMessage(null);
    try {
      await addFingerprint(password);
      form.reset();
      f.setMessage({ text: "Fingerprint unlock is on for this phone.", ok: true });
      await load();
    } catch (err) {
      const cancelled = err instanceof Error && ["NotAllowedError", "AbortError"].includes(err.name);
      f.setMessage({ text: cancelled ? "That was cancelled. Nothing was changed." : describeError(err), ok: false });
    }
    f.setBusy(false);
  }

  const remove = async (id: string) => {
    await api("DELETE", `/api/passkeys/${encodeURIComponent(id)}`, { activity: true }).catch(() => undefined);
    await load();
  };

  return (
    <div className="stack">
      <h3 className="month">Fingerprint unlock</h3>
      <p>
        Open the lock with your phone&apos;s fingerprint (or face, or screen lock) instead of the PIN. The sensor check happens on your phone. Natter never sees it, and the PIN keeps working.
      </p>
      {keys && keys.length > 0 ? (
        <div>
          {keys.map((k) => (
            <div key={k.id} className="toggle">
              <span>
                {k.label}
                <small>{k.lastUsedAt ? `Last used ${new Date(k.lastUsedAt).toLocaleString()}` : "Not used yet"}</small>
              </span>
              <button type="button" className="btn small danger" onClick={() => void remove(k.id)}>
                Remove
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {supported === false ? (
        <p className="notice">This browser can&apos;t use a fingerprint here. The PIN works everywhere.</p>
      ) : (
        <form onSubmit={add} className="stack">
          <div className="field">
            <label htmlFor="fpw">Your password (to add fingerprint unlock)</label>
            <input id="fpw" name="password" type="password" className="input" autoComplete="current-password" required />
          </div>
          <Message m={f.message} />
          <button className="btn" disabled={f.busy || supported === null}>
            {keys && keys.length > 0 ? "Add another phone" : "Add fingerprint unlock"}
          </button>
        </form>
      )}
    </div>
  );
}

const FORMATS = [
  { id: "json", label: "Everything (can be restored)" },
  { id: "html", label: "Readable web page" },
  { id: "md", label: "Markdown, for other note apps" },
] as const;

/** Downloads the whole notebook. Asks for the password, so an unlocked phone alone isn't enough. */
function Download() {
  const f = useFormState();
  const [format, setFormat] = useState<(typeof FORMATS)[number]["id"]>("json");

  async function download(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    f.setBusy(true);
    f.setMessage(null);
    try {
      const res = await fetch("/api/export", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-natter-activity": "1" },
        body: JSON.stringify({ password, format }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiFailure(res.status, data?.error ?? "error", data);
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `natter-export.${format}`;
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      form.reset();
      f.setMessage({ text: `Downloaded ${name}.`, ok: true });
    } catch (err) {
      f.setMessage({ text: describeError(err), ok: false });
    }
    f.setBusy(false);
  }

  return (
    <form onSubmit={(e) => void download(e)} className="stack">
      <div className="field">
        <label htmlFor="export-format">What to download</label>
        <select id="export-format" className="input" value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>
          {FORMATS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="export-password">Your password</label>
        <input id="export-password" name="password" type="password" className="input" autoComplete="current-password" required />
      </div>
      <Message m={f.message} />
      <button className="btn" disabled={f.busy}>
        {f.busy ? "Preparing…" : "Download"}
      </button>
    </form>
  );
}

function Restore() {
  const f = useFormState();
  const [progress, setProgress] = useState<string | null>(null);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    f.setBusy(true);
    f.setMessage(null);
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error("That file is too big to be a Natter backup.");
      const r = await restoreFromBackup(await file.text(), (done, total) => setProgress(`Restoring ${done} of ${total}…`));
      const parts = [`Restored ${r.created} ${r.created === 1 ? "page" : "pages"}`];
      if (r.existing) parts.push(`${r.existing} already here`);
      if (r.skipped) parts.push(`${r.skipped} skipped (not pages)`);
      if (r.failed) parts.push(`${r.failed} failed`);
      const stopped = r.stoppedBecause ? ` Stopped early because the app ${r.stoppedBecause === "locked" ? "locked" : "signed out"}. Open it again and restore the same file to finish; nothing is duplicated.` : "";
      f.setMessage({ text: `${parts.join(", ")}.${stopped}`, ok: !r.failed && !r.stoppedBecause });
      void loadNotes(true);
    } catch (err) {
      f.setMessage({ text: err instanceof Error ? err.message : "Couldn't read that file.", ok: false });
    }
    setProgress(null);
    f.setBusy(false);
    input.value = "";
  }

  return (
    <div className="stack">
      <h3 className="month">Restore from a backup</h3>
      <p>Choose a JSON file you downloaded above. Pages keep their original dates. Pages already in the notebook are never changed, so restoring the same file twice is safe.</p>
      <div className="field">
        <label htmlFor="restore">Backup file (.json)</label>
        <input id="restore" type="file" accept=".json,application/json" className="input" disabled={f.busy} onChange={(e) => void onFile(e)} />
      </div>
      {progress ? <div className="notice" role="status">{progress}</div> : <Message m={f.message} />}
    </div>
  );
}

function ChangePin({ attempts }: { attempts: number }) {
  const f = useFormState();
  const [pin, setPin] = useState("");
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    f.setBusy(true);
    f.setMessage(null);
    try {
      await api("POST", "/api/account/pin", { body: { password: data.get("password"), newPin: pin }, activity: true });
      f.setMessage({ text: "PIN changed.", ok: true });
      form.reset();
      setPin("");
    } catch (err) {
      f.setMessage({ text: describeError(err), ok: false });
    }
    f.setBusy(false);
  }
  return (
    <form onSubmit={submit} className="stack">
      <h3 className="month">Change PIN</h3>
      <div className="field">
        <label htmlFor="newpin">New PIN (2–8 digits)</label>
        <input id="newpin" className="input" inputMode="numeric" pattern="[0-9]{2,8}" maxLength={8} autoComplete="off" required value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
        {pin.length >= 2 ? <span className="hint">{pinRisk(pin.length, attempts)}</span> : null}
      </div>
      <div className="field">
        <label htmlFor="pinpw">Your password</label>
        <input id="pinpw" name="password" type="password" className="input" autoComplete="current-password" required />
      </div>
      <Message m={f.message} />
      <button className="btn" disabled={f.busy || pin.length < 2}>
        Change PIN
      </button>
    </form>
  );
}

function ChangePassword() {
  const f = useFormState();
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (data.get("newPassword") !== data.get("again")) return f.setMessage({ text: "The new passwords don't match.", ok: false });
    f.setBusy(true);
    f.setMessage(null);
    try {
      await api("POST", "/api/account/password", { body: { currentPassword: data.get("currentPassword"), newPassword: data.get("newPassword") }, activity: true });
      f.setMessage({ text: "Password changed. Your other devices were signed out.", ok: true });
      form.reset();
    } catch (err) {
      f.setMessage({ text: describeError(err), ok: false });
    }
    f.setBusy(false);
  }
  return (
    <form onSubmit={submit} className="stack">
      <h3 className="month">Change password</h3>
      <div className="field">
        <label htmlFor="cur">Current password</label>
        <input id="cur" name="currentPassword" type="password" className="input" autoComplete="current-password" required />
      </div>
      <div className="field">
        <label htmlFor="new1">New password</label>
        <input id="new1" name="newPassword" type="password" className="input" autoComplete="new-password" required minLength={10} />
      </div>
      <div className="field">
        <label htmlFor="new2">New password again</label>
        <input id="new2" name="again" type="password" className="input" autoComplete="new-password" required />
      </div>
      <Message m={f.message} />
      <button className="btn" disabled={f.busy}>
        Change password
      </button>
    </form>
  );
}

function RecoveryCodes() {
  const f = useFormState();
  const [remaining, setRemaining] = useState<number | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    api<{ remaining: number }>("GET", "/api/account/recovery-codes", { activity: true })
      .then((r) => setRemaining(r.remaining))
      .catch(() => undefined);
  }, [codes]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    f.setBusy(true);
    f.setMessage(null);
    try {
      const res = await api<{ recoveryCodes: string[] }>("POST", "/api/account/recovery-codes", { body: { password: data.get("password") }, activity: true });
      setCodes(res.recoveryCodes);
    } catch (err) {
      f.setMessage({ text: describeError(err), ok: false });
    }
    f.setBusy(false);
  }

  return (
    <form onSubmit={submit} className="stack">
      <h3 className="month">Recovery codes</h3>
      <p>
        {remaining === null ? "" : `${remaining} unused ${remaining === 1 ? "code" : "codes"} left. `}
        Making new ones replaces all the old ones.
      </p>
      {codes ? (
        <>
          <div className="codes">
            {codes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <p className="notice">Save these now. They won&apos;t be shown again.</p>
        </>
      ) : (
        <>
          <div className="field">
            <label htmlFor="rcpw">Your password</label>
            <input id="rcpw" name="password" type="password" className="input" autoComplete="current-password" required />
          </div>
          <Message m={f.message} />
          <button className="btn" disabled={f.busy}>
            Make new recovery codes
          </button>
        </>
      )}
    </form>
  );
}

function Devices() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const load = useCallback(async () => {
    try {
      setDevices((await api<{ devices: Device[] }>("GET", "/api/devices", { activity: true })).devices);
    } catch {
      setDevices([]);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const revoke = async (id: string) => {
    await api("DELETE", `/api/devices/${id}`, { activity: true }).catch(() => undefined);
    void load();
  };
  const revokeOthers = async () => {
    await api("POST", "/api/devices/revoke-others", { activity: true }).catch(() => undefined);
    void load();
  };

  if (!devices) return <p>Loading…</p>;
  return (
    <>
      {devices.map((d) => (
        <div key={d.id} className="toggle">
          <span>
            {d.label}
            {d.current ? " (this device)" : ""}
            <small>Last used {new Date(d.lastSeenAt).toLocaleString()}</small>
          </span>
          {d.current ? null : (
            <button type="button" className="btn small danger" onClick={() => void revoke(d.id)}>
              Sign out
            </button>
          )}
        </div>
      ))}
      {devices.length > 1 ? (
        <p>
          <button type="button" className="btn danger" onClick={() => void revokeOthers()}>
            Sign out all other devices
          </button>
        </p>
      ) : null}
    </>
  );
}
