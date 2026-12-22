import { cpSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { devices, expect, test as base, request as pwRequest, type BrowserContext, type Page } from "@playwright/test";

const ORIGIN = "http://localhost:3200";
const SETUP_TOKEN = "e2e-setup-token-0123456789";
const USERNAME = "e2e-reader";
const PASSWORD = "e2e-test-passphrase-123";
const PIN = "42";
const json = { origin: ORIGIN };

// Things that mean the app is broken for real (not the expected 423s and offline errors).
const SERIOUS = /Content Security Policy|Refused to|Minified React error|Hydration|Uncaught/i;

/**
 * The tests follow one person through one signed-in phone, in order, so they share a single browser
 * context (cookies, storage). Each test still gets its own fresh page.
 */
const test = base.extend<object, { shared: BrowserContext }>({
  shared: [
    async ({ browser }, use) => {
      const ctx = await browser.newContext({ ...devices["Pixel 7"], baseURL: ORIGIN });
      await use(ctx);
      await ctx.close();
    },
    { scope: "worker" },
  ],
  context: async ({ shared }, use) => {
    await use(shared);
  },
  page: async ({ shared }, use) => {
    const page = await shared.newPage();
    await use(page);
    await page.close();
  },
});

test.describe.configure({ mode: "serial" });

let problems: string[] = [];
test.beforeEach(({ page }) => {
  problems = [];
  page.on("console", (m) => {
    if (m.type() === "error" && SERIOUS.test(m.text())) problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(String(e)));
});
test.afterEach(() => {
  expect(problems, "browser reported a serious error").toEqual([]);
});

/** Opens the quick lock from the test side, without spending the 8 s window on keypad taps. */
async function unlockViaApi(page: Page) {
  const r = await page.request.post("/api/session/unlock", { data: { pin: PIN }, headers: json });
  expect(r.ok()).toBeTruthy();
}

async function loginViaApi(context: BrowserContext) {
  const r = await context.request.post("/api/login", { data: { username: USERNAME, password: PASSWORD }, headers: json });
  expect(r.ok()).toBeTruthy();
}

type ListedNote = { createdAt?: string; payload: { title: string; body: string; kind?: string; source?: { url: string } } | null };
async function listNotes(page: Page): Promise<ListedNote[]> {
  await unlockViaApi(page);
  const r = await page.request.get("/api/notes");
  expect(r.status()).toBe(200);
  return (await r.json()).items;
}

const saved = (page: Page) => page.getByRole("status").filter({ hasText: /^Saved$/ }).first();
const editor = (page: Page) => page.getByLabel("Page", { exact: true });
// Next adds its own hidden role=alert for screen readers, so look only inside the form.
const formError = (page: Page) => page.locator("form [role=alert]");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

/** Copies the running database's files and reports whether any contains the text. */
function databaseFilesContain(needle: string): boolean {
  const copy = ".data/e2e/copy";
  rmSync(copy, { recursive: true, force: true });
  cpSync(".data/e2e/db", copy, { recursive: true });
  const bytes = Buffer.from(needle);
  const found = filesUnder(copy).some((f) => readFileSync(f).includes(bytes));
  rmSync(copy, { recursive: true, force: true });
  return found;
}

const recoveryCodes: string[] = [];

test("first visit goes to setup; a wrong token is refused; setup hands out recovery codes", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);

  const fill = async (token: string) => {
    await page.getByLabel("Setup token", { exact: true }).fill(token);
    await page.getByLabel("Username", { exact: true }).fill(USERNAME);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Password again", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Lock PIN", { exact: true }).fill(PIN);
    await page.getByLabel("PIN again", { exact: true }).fill(PIN);
    await page.getByRole("button", { name: "Create my notebook" }).click();
  };

  await fill("not-the-token-at-all");
  await expect(formError(page)).toHaveText(/\S/);
  await expect(page.getByRole("heading", { name: "Save these two things" })).toHaveCount(0);

  await fill(SETUP_TOKEN);
  await expect(page.getByRole("heading", { name: "Save these two things" })).toBeVisible();
  const codes = await page.locator(".codes span").allInnerTexts();
  expect(codes).toHaveLength(8);
  expect(new Set(codes).size).toBe(8);
  recoveryCodes.push(...codes);

  const start = page.getByRole("button", { name: "Start writing" });
  await expect(start).toBeDisabled();
  await page.getByLabel("I saved my recovery codes.").check();
  await expect(start).toBeDisabled(); // both boxes are required
  await page.getByLabel("I saved a copy of NOTES_KEYS in my password manager.").check();
  await start.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(editor(page)).toBeVisible();
});

test("the sign-in cookie is private and lasts well past 7 days", async ({ page, context }) => {
  await page.goto("/");
  const cookie = (await context.cookies()).find((c) => c.name.endsWith("natter_session"));
  expect(cookie, "session cookie").toBeTruthy();
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.sameSite).toBe("Lax");
  expect(cookie!.expires - Date.now() / 1000).toBeGreaterThan(7 * 24 * 3600);
  expect(await page.evaluate(() => document.cookie)).not.toContain("natter_session");
});

test("a page saves, appears in Pages, and the database never holds it as readable text", async ({ page }) => {
  await unlockViaApi(page);
  await page.goto("/");
  await editor(page).fill("Reading notes\nThe obstacle is the way. MARKER_ONE_8841 #reading");
  await expect(saved(page)).toBeVisible();

  await unlockViaApi(page);
  await page.goto("/pages");
  await expect(page.getByText("Reading notes")).toBeVisible();

  expect(databaseFilesContain("MARKER_ONE_8841")).toBe(false);
  expect(databaseFilesContain("Reading notes")).toBe(false);
  expect(databaseFilesContain("obstacle is the way")).toBe(false);
  // Control: the same search does find text that is stored in the clear, so the check can fail.
  expect(databaseFilesContain(USERNAME)).toBe(true);
});

test("responses carry a CSP whose nonce matches the page, and API replies are never cached", async ({ page }) => {
  await unlockViaApi(page);
  const res = await page.request.get("/pages");
  const csp = res.headers()["content-security-policy"] ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce).toBeTruthy();
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).not.toContain("unsafe-inline");
  expect(await res.text()).toContain(`nonce="${nonce}"`);
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["referrer-policy"]).toBe("no-referrer");

  const api = await page.request.get("/api/notes");
  expect(api.headers()["cache-control"]).toContain("no-store");
});

test("every screen loads without CSP or script errors and fits a phone screen", async ({ page }) => {
  for (const path of ["/", "/pages", "/settings", "/trash"]) {
    await unlockViaApi(page);
    await page.goto(path);
    await expect(page.getByRole("navigation", { name: "Notebook" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/screens/${path === "/" ? "write" : path.slice(1)}.png` }); // for a human to look at
  }
});

test("idle lock hides old pages but still lets you write; a 2-digit PIN opens it again", async ({ page }) => {
  await unlockViaApi(page);
  await page.goto("/pages");
  await expect(page.getByText("Reading notes")).toBeVisible();

  // No activity from here on: the server locks the session after 8 s.
  const lockDialog = page.getByRole("dialog", { name: "Locked" });
  await expect(lockDialog).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: "test-results/screens/locked.png" });
  await expect(page.getByText("Reading notes")).toHaveCount(0);
  expect((await page.request.get("/api/notes")).status()).toBe(423);

  // Writing while locked still works, including a second save of the same page.
  await page.goto("/");
  await expect(page.getByText(/old pages are hidden/i)).toBeVisible();
  await editor(page).fill("Locked page\nWritten without a PIN. LOCKED_MARKER_5530");
  await expect(saved(page)).toBeVisible();
  await editor(page).fill("Locked page\nWritten without a PIN. LOCKED_MARKER_5530 and then edited again.");
  await expect(saved(page)).toBeVisible();
  expect((await page.request.get("/api/notes")).status()).toBe(423);

  await page.getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("button", { name: "4", exact: true }).click();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await expect(lockDialog).toHaveCount(0);

  await page.getByRole("link", { name: "Pages" }).click();
  await expect(page.getByText("Reading notes")).toBeVisible();
  await expect(page.getByText("Locked page")).toBeVisible();
  await expect(page.getByText("and then edited again")).toBeVisible();
  expect(databaseFilesContain("LOCKED_MARKER_5530")).toBe(false);
});

test("five wrong PINs sign that device out and ask for the password", async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: ORIGIN, ...devices["Pixel 7"] });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Username", { exact: true }).fill(USERNAME);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(editor(page)).toBeVisible();

  // On the write screen the lock keeps the page open for writing; the keypad opens from the banner.
  await page.getByRole("button", { name: "Lock now" }).click();
  await expect(page.getByText(/old pages are hidden/i)).toBeVisible();
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("dialog", { name: "Locked" })).toBeVisible();

  // A single stray tap on "Sign out" (it sits next to the 0) must not end the sign-in.
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("button", { name: "Confirm sign out" })).toBeVisible();
  expect(page.url()).not.toContain("/login");

  for (let i = 0; i < 5; i++) {
    if (page.url().includes("/login")) break;
    await page.getByRole("button", { name: "9", exact: true }).click();
    await page.getByRole("button", { name: "9", exact: true }).click();
    await page.waitForTimeout(400);
  }
  await expect(page).toHaveURL(/\/login\?reason=pin/);
  await expect(page.getByText(/too many wrong PINs/i)).toBeVisible();
  expect((await ctx.request.get("/api/session")).ok()).toBeTruthy();
  expect(await (await ctx.request.get("/api/session")).json()).toEqual({ authenticated: false });
  await ctx.close();
});

test("a device can be signed out remotely from another one", async ({ page, browser }) => {
  const other = await browser.newContext({ baseURL: ORIGIN });
  await loginViaApi(other);
  expect((await (await other.request.get("/api/session")).json()).authenticated).toBe(true);

  await unlockViaApi(page);
  const devices = (await (await page.request.get("/api/devices")).json()).devices as { id: string; current: boolean }[];
  const target = devices.find((d) => !d.current);
  expect(target, "second device listed").toBeTruthy();
  const del = await page.request.delete(`/api/devices/${target!.id}`, { headers: json });
  expect(del.ok()).toBeTruthy();

  expect(await (await other.request.get("/api/session")).json()).toEqual({ authenticated: false });
  expect((await (await page.request.get("/api/session")).json()).authenticated).toBe(true); // we are still in
  await other.close();
});

test("words typed offline are kept and arrive exactly once when the connection returns", async ({ page, context }) => {
  await unlockViaApi(page);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();

  await context.setOffline(true);
  await editor(page).fill("Offline page\nTyped with no signal. OFFLINE_MARKER_7312");
  await expect(page.getByRole("status").filter({ hasText: /kept on this device/ }).first()).toBeVisible();

  await context.setOffline(false);
  await expect(saved(page)).toBeVisible({ timeout: 45_000 });

  const countOnServer = async () =>
    (await listNotes(page)).filter((n) => n.payload?.body.includes("OFFLINE_MARKER_7312")).length;
  await expect.poll(countOnServer, { timeout: 30_000, intervals: [1000] }).toBe(1);
  await page.waitForTimeout(3000); // a late retry must not create a second copy
  expect(await countOnServer()).toBe(1);
});

test("sharing a quote from another Android app opens a new page with the quote and its source", async ({ page }) => {
  await unlockViaApi(page);
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

  // This is exactly what Android's Share sheet sends to an installed app.
  const status = await page.evaluate(async () => {
    const fd = new FormData();
    fd.set("title", "An essay on habits");
    fd.set("text", "Small habits compound. SHARE_MARKER_3318");
    fd.set("url", "https://example.com/essay");
    return (await fetch("/share", { method: "POST", body: fd })).status;
  });
  expect(status).toBe(200);

  await unlockViaApi(page);
  await page.goto("/");
  await expect(editor(page)).toHaveValue(/> Small habits compound\. SHARE_MARKER_3318/);
  await expect(editor(page)).toHaveValue(/https:\/\/example\.com\/essay/);
  await expect(saved(page)).toBeVisible();

  const found = (await listNotes(page)).find((n) => n.payload?.body.includes("SHARE_MARKER_3318"));
  expect(found?.payload).toMatchObject({ kind: "reading", title: "An essay on habits", source: { url: "https://example.com/essay" } });

  // The shared words are used once: opening the app again starts a blank page, not a second copy.
  await unlockViaApi(page);
  await page.goto("/");
  await expect(editor(page)).toHaveValue("");
  expect((await listNotes(page)).filter((n) => n.payload?.body.includes("SHARE_MARKER_3318"))).toHaveLength(1);
  expect(databaseFilesContain("SHARE_MARKER_3318")).toBe(false);
});

test("the app opens with no connection at all, and what you write arrives later", async ({ page, context }) => {
  await unlockViaApi(page);
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await page.reload(); // now the worker has seen (and kept) the write screen
  await expect(editor(page)).toBeVisible();

  await context.setOffline(true);
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await editor(page).fill("Opened offline\nWritten with no signal at all. OFFLINE_START_MARKER_6120");
  await expect(page.getByRole("status").filter({ hasText: /kept on this device/ }).first()).toBeVisible();

  await context.setOffline(false);
  const countOnServer = async () =>
    (await listNotes(page)).filter((n) => n.payload?.body.includes("OFFLINE_START_MARKER_6120")).length;
  await expect.poll(countOnServer, { timeout: 45_000, intervals: [1000] }).toBe(1);
});

test("fingerprint unlock: opens the lock by itself, falls back to the PIN pad, and can be removed", async ({ page, context }) => {
  // A virtual phone sensor. "isUserVerified" is whether the finger was accepted, as with a real reader.
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const lockDialog = page.getByRole("dialog", { name: "Locked" });
  const lockNow = async () => {
    const r = await page.request.post("/api/session/lock", { headers: json });
    expect(r.ok(), "the session locked").toBeTruthy();
  };

  // Add it in Settings (asks for the password).
  await unlockViaApi(page);
  await page.goto("/settings");
  await page.getByLabel("Your password (to add fingerprint unlock)").fill("wrong-password-here");
  await page.getByRole("button", { name: "Add fingerprint unlock" }).click();
  await expect(formError(page).filter({ hasText: /password/i }).first()).toBeVisible(); // refused without the right password
  await page.getByLabel("Your password (to add fingerprint unlock)").fill(PASSWORD);
  await page.getByRole("button", { name: "Add fingerprint unlock" }).click();
  await expect(page.getByText("Fingerprint unlock is on for this phone.")).toBeVisible();

  // Locked, then opening the Pages screen: the fingerprint is asked for and opens it with no PIN tap.
  await lockNow();
  await page.goto("/pages");
  await expect(page.getByText("Reading notes")).toBeVisible();
  await expect(lockDialog).toHaveCount(0);
  await unlockViaApi(page);
  const used = (await (await page.request.get("/api/passkeys")).json()).passkeys as { lastUsedAt: string | null }[];
  expect(used).toHaveLength(1);
  expect(used[0]!.lastUsedAt).toBeTruthy();

  // The finger isn't accepted: the prompt fails, the keypad is still there, and the PIN works.
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });
  await lockNow();
  await page.goto("/pages");
  await expect(lockDialog).toBeVisible();
  await expect(page.getByRole("button", { name: "Use fingerprint" })).toBeVisible();
  await page.getByRole("button", { name: "4", exact: true }).click();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await expect(lockDialog).toHaveCount(0);
  await expect(page.getByText("Reading notes")).toBeVisible();
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });

  // Remove it: the server then has nothing to offer, and the lock screen is just the PIN pad.
  await unlockViaApi(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Remove" }).first().click();
  await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0);
  await lockNow();
  expect((await page.request.post("/api/session/unlock/passkey/options", { headers: json })).status()).toBe(404);
  await page.goto("/pages");
  await expect(lockDialog).toBeVisible();
  await expect(page.getByRole("button", { name: "Use fingerprint" })).toHaveCount(0);

  await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
  await cdp.send("WebAuthn.disable");
});

test("restoring a backup file brings pages back with their original dates, and twice changes nothing", async ({ page }) => {
  const backup = {
    exportedAt: "2026-12-01T00:00:00.000Z",
    count: 3,
    notes: [
      { id: "6f1c1d52-3b1f-4c55-9a8e-0a1b2c3d4e01", createdAt: "2023-03-04T10:00:00.000Z", updatedAt: "2023-03-05T11:30:00.000Z", payload: { v: 1, title: "Old thought", body: "Old thought\nFrom the archive. BACKUP_MARKER_2208 #archive", tags: ["archive"], kind: "note" } },
      { id: "6f1c1d52-3b1f-4c55-9a8e-0a1b2c3d4e02", createdAt: "2024-01-09T08:15:00.000Z", updatedAt: "2024-01-09T08:15:00.000Z", payload: { v: 1, title: "Another", body: "Another page\nBACKUP_MARKER_2208 too", tags: [], kind: "note" } },
      { id: "not-a-page", payload: null },
    ],
  };
  const upload = async () => {
    await unlockViaApi(page);
    await page.goto("/settings");
    await page.locator("#restore").setInputFiles({ name: "natter-export.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  };

  await upload();
  await expect(page.getByText("Restored 2 pages, 1 skipped (not pages).")).toBeVisible();
  const restored = (await listNotes(page)).filter((n) => n.payload?.body.includes("BACKUP_MARKER_2208"));
  expect(restored).toHaveLength(2);
  expect(restored.map((n) => n.createdAt?.slice(0, 10)).sort()).toEqual(["2023-03-04", "2024-01-09"]);

  await upload();
  await expect(page.getByText("Restored 0 pages, 2 already here, 1 skipped (not pages).")).toBeVisible();
  expect((await listNotes(page)).filter((n) => n.payload?.body.includes("BACKUP_MARKER_2208"))).toHaveLength(2);
  expect(databaseFilesContain("BACKUP_MARKER_2208")).toBe(false);

  // A file that isn't a backup is refused with a plain sentence.
  await unlockViaApi(page);
  await page.locator("#restore").setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from("this is not json") });
  await expect(page.getByText(/isn't a Natter backup/)).toBeVisible();
});

/** Makes Chrome see the S-Pen over a spot on the page: the same pointer events a real pen sends. */
async function penOver(page: Page, x: number, y: number) {
  const cdp = await page.context().newCDPSession(page);
  for (const [dx, type] of [[0, "mouseMoved"], [6, "mouseMoved"]] as const) {
    await cdp.send("Input.dispatchMouseEvent", { type, x: x + dx, y, pointerType: "pen" });
  }
  return cdp;
}

test("S-Pen writing that runs onto the next row stays one line; deliberate new lines stay", async ({ page, context }) => {
  await page.goto("/");
  const box = editor(page);
  await expect(box).toBeVisible();
  await box.click();
  const r = (await box.boundingBox())!;
  const cdp = await penOver(page, r.x + 40, r.y + 30);

  // Samsung hands over a written sentence that wrapped onto a second row.
  await cdp.send("Input.insertText", { text: "The quick brown\nfox jumps" });
  await expect(box).toHaveValue("The quick brown fox jumps");
  // Carrying on, on yet another row.
  await cdp.send("Input.insertText", { text: "\nover the dog" });
  await expect(box).toHaveValue("The quick brown fox jumps over the dog");

  // A new line on purpose: the ↵ button that appears while the pen is in use, then more writing.
  await page.getByRole("button", { name: "New line" }).click();
  await cdp.send("Input.insertText", { text: "Second line" });
  await expect(box).toHaveValue("The quick brown fox jumps over the dog\nSecond line");
  // The Enter key too.
  await page.keyboard.press("Enter");
  await cdp.send("Input.insertText", { text: "Third" });
  await expect(box).toHaveValue("The quick brown fox jumps over the dog\nSecond line\nThird");
  // Pasted lines keep their line breaks.
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  await page.evaluate(() => navigator.clipboard.writeText("\npasted one\npasted two"));
  await page.keyboard.press("Control+V");
  await expect(box).toHaveValue("The quick brown fox jumps over the dog\nSecond line\nThird\npasted one\npasted two");

  // There's always room to write below the last line, and a pen touching there reaches the text box.
  const room = await box.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(el).paddingBottom);
    const x = rect.left + rect.width / 2;
    const y = rect.bottom - pad / 2;
    window.scrollTo(0, window.scrollY + rect.bottom - window.innerHeight * 0.75);
    const after = el.getBoundingClientRect();
    const hit = document.elementFromPoint(x, after.bottom - pad / 2);
    return { pad, viewport: window.innerHeight, hitsBox: hit === el, y };
  });
  expect(room.pad).toBeGreaterThan(room.viewport * 0.35);
  expect(room.hitsBox).toBe(true);

  await expect(saved(page)).toBeVisible();
  const bodies = (await listNotes(page)).map((n) => n.payload?.body);
  expect(bodies).toContain("The quick brown fox jumps over the dog\nSecond line\nThird\npasted one\npasted two");

  // Without the pen (a keyboard, or voice typing), line breaks are left exactly as they come.
  const fresh = await context.newPage();
  await fresh.goto("/");
  await editor(fresh).click();
  const cdp2 = await fresh.context().newCDPSession(fresh);
  await cdp2.send("Input.insertText", { text: "line one\nline two" });
  await expect(editor(fresh)).toHaveValue("line one\nline two");
  await fresh.close();
});

test("writing with the pen keeps the lock open; stopping lets it close on time, even with saves going on", async ({ page }) => {
  await unlockViaApi(page);
  await page.goto("/");
  const box = editor(page);
  await box.click();
  const r = (await box.boundingBox())!;
  const cdp = await penOver(page, r.x + 40, r.y + 30);
  // 14 s of pen writing (no key presses, no taps) against an 8 s lock: it stays open.
  for (let i = 0; i < 7; i++) {
    await cdp.send("Input.insertText", { text: `word${i} ` });
    await page.waitForTimeout(2000);
  }
  await expect(page.getByText(/old pages are hidden/i)).toHaveCount(0);
  expect((await page.request.get("/api/notes")).status()).toBe(200);

  // Then nothing. Saves of what was written still go out, but they don't count as the person being there.
  const started = Date.now();
  // On the writing screen a lock doesn't take the page away: it says old pages are hidden.
  await expect(page.getByText(/old pages are hidden/i)).toBeVisible({ timeout: 30_000 });
  expect(Date.now() - started).toBeLessThan(20_000);
  expect((await page.request.get("/api/notes")).status()).toBe(423);
  await unlockViaApi(page);
});

test("the pen check shows what the phone sends, without showing the words", async ({ page }) => {
  await unlockViaApi(page);
  await page.goto("/settings");
  await page.getByText("Pen check (if writing doesn't behave)").click();
  const practice = page.getByLabel("Pen practice box");
  await practice.click();
  const r = (await practice.boundingBox())!;
  const cdp = await penOver(page, r.x + 20, r.y + 20);
  await cdp.send("Input.insertText", { text: "Secret words\nhere" });
  const log = page.getByLabel("What the phone sent");
  await expect(log).toContainText("beforeinput insertText");
  await expect(log).toContainText('"aaaaaa·aaaaa⏎aaaa"');
  await expect(log).toContainText(/pen (over|move) hovering/);
  await expect(log).not.toContainText("Secret");
});

test("a recovery code resets the password once, and only once", async ({ browser }) => {
  expect(recoveryCodes.length).toBeGreaterThan(0);
  const code = recoveryCodes[0]!;
  const NEW_PASSWORD = "brand-new-passphrase-456";

  const recover = async (password: string) => {
    const ctx = await browser.newContext({ baseURL: ORIGIN, ...devices["Pixel 7"] });
    const page = await ctx.newPage();
    await page.goto("/recover");
    await page.getByLabel("Username", { exact: true }).fill(USERNAME);
    await page.getByLabel("Recovery code", { exact: true }).fill(code);
    await page.getByLabel("New password", { exact: true }).fill(password);
    await page.getByLabel("New password again", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Reset password" }).click();
    return { ctx, page };
  };

  const first = await recover(NEW_PASSWORD);
  await expect(editor(first.page)).toBeVisible();
  await first.ctx.close();

  const old = await pwRequest.newContext({ baseURL: ORIGIN });
  expect((await old.post("/api/login", { data: { username: USERNAME, password: PASSWORD }, headers: json })).status()).toBe(401);
  expect((await old.post("/api/login", { data: { username: USERNAME, password: NEW_PASSWORD }, headers: json })).status()).toBe(200);
  await old.dispose();

  const second = await recover("yet-another-passphrase-789");
  await expect(formError(second.page)).toHaveText(/\S/);
  await expect(second.page).toHaveURL(/\/recover$/);
  await second.ctx.close();
});
