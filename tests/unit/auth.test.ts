import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { throttle } from "@/db/schema";
import {
  generateRecoveryCodes,
  hashPassword,
  hashPin,
  hashRecoveryCode,
  normalizeRecoveryCode,
  passwordSchema,
  pinSchema,
  usernameSchema,
  verifyPassword,
  verifyPin,
} from "@/server/auth";
import { resetEnvForTests } from "@/server/env";
import { checkThrottle, clearThrottle, recordFailure } from "@/server/throttle";
import { b64, fakeClock, freshDb, useTestEnv } from "../helpers";

describe("passwords and PINs", () => {
  beforeEach(() => useTestEnv());

  it("hashes with Argon2id and verifies", async () => {
    const h = await hashPassword("a long enough password");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(h, "a long enough password")).toBe(true);
    expect(await verifyPassword(h, "a long enough passwore")).toBe(false);
  });

  it("treats an unknown user like a wrong password, without throwing", async () => {
    expect(await verifyPassword(null, "whatever")).toBe(false);
    expect(await verifyPassword(undefined, "whatever")).toBe(false);
    expect(await verifyPassword("not-a-real-hash", "whatever")).toBe(false);
  });

  it("accepts a 2-digit PIN, and 8 digits, but not 1, 9, or non-digits", () => {
    for (const ok of ["42", "07", "1234", "12345678"]) expect(pinSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["4", "123456789", "4a", "", " 42", "4 2", "-42"]) expect(pinSchema.safeParse(bad).success, bad).toBe(false);
  });

  it("enforces a reasonable password and username shape", () => {
    expect(passwordSchema.safeParse("short").success).toBe(false);
    expect(passwordSchema.safeParse("four random words here").success).toBe(true);
    expect(usernameSchema.parse("  Owner ")).toBe("owner");
    expect(usernameSchema.safeParse("a").success).toBe(false);
    expect(usernameSchema.safeParse("has space").success).toBe(false);
  });

  it("keys the PIN hash with the server pepper: a database leak alone can't brute-force it", async () => {
    const h = await hashPin("42");
    expect(await verifyPin(h, "42")).toBe(true);
    expect(await verifyPin(h, "43")).toBe(false);
    // Same hash, but a server with a different pepper (i.e. an attacker with only the DB dump).
    process.env.AUTH_PEPPER = b64();
    resetEnvForTests();
    expect(await verifyPin(h, "42")).toBe(false);
  });
});

describe("recovery codes", () => {
  beforeEach(() => useTestEnv());

  it("makes 8 distinct codes of 10 unambiguous characters", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  });

  it("forgives how you type them: case, spaces, dashes, look-alike letters", () => {
    const [code] = generateRecoveryCodes(1);
    const messy = ` ${code!.toLowerCase().replace("-", " - ")} `;
    expect(hashRecoveryCode(messy)).toBe(hashRecoveryCode(code!));
    expect(normalizeRecoveryCode("oO iIlL")).toBe("001111");
  });

  it("is stored as a keyed hash, not the code", () => {
    const [code] = generateRecoveryCodes(1);
    const h = hashRecoveryCode(code!);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(normalizeRecoveryCode(code!));
    process.env.AUTH_PEPPER = b64();
    resetEnvForTests();
    expect(hashRecoveryCode(code!)).not.toBe(h);
  });
});

describe("login throttle", () => {
  let db: Db;
  let clock: ReturnType<typeof fakeClock>;
  const KEYS = ["login:global", "login:ip:abc"];

  beforeAll(async () => {
    useTestEnv();
    db = await freshDb();
  });
  beforeEach(async () => {
    clock?.restore();
    clock = fakeClock();
    await db.delete(throttle);
  });
  afterAll(() => clock?.restore());

  it("lets you make a few typos for free", async () => {
    for (let i = 0; i < 4; i++) await recordFailure(db, KEYS);
    expect(await checkThrottle(db, KEYS)).toEqual({ allowed: true });
  });

  it("then makes each failure wait twice as long, up to 15 minutes", async () => {
    for (let i = 0; i < 4; i++) await recordFailure(db, KEYS);
    const waits: number[] = [];
    for (let i = 0; i < 12; i++) {
      await recordFailure(db, KEYS);
      const s = await checkThrottle(db, KEYS);
      if (!s.allowed) waits.push(s.retryAfterSec);
    }
    expect(waits.slice(0, 5)).toEqual([2, 4, 8, 16, 32]);
    expect(Math.max(...waits)).toBe(900);
  });

  it("is not a lockout: the wait ends by itself", async () => {
    for (let i = 0; i < 6; i++) await recordFailure(db, KEYS); // 4 free + 2 => waits 4 s
    expect((await checkThrottle(db, KEYS)).allowed).toBe(false);
    clock.advance(5_000);
    expect(await checkThrottle(db, KEYS)).toEqual({ allowed: true });
  });

  it("forgets old failures after an hour of quiet", async () => {
    for (let i = 0; i < 8; i++) await recordFailure(db, KEYS);
    clock.advance(61 * 60 * 1000);
    await recordFailure(db, KEYS); // counter restarts at 1
    expect(await checkThrottle(db, KEYS)).toEqual({ allowed: true });
  });

  it("clears on success", async () => {
    for (let i = 0; i < 8; i++) await recordFailure(db, KEYS);
    await clearThrottle(db, KEYS);
    expect(await checkThrottle(db, KEYS)).toEqual({ allowed: true });
  });
});
