import { hash, verify } from "@node-rs/argon2";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { pepperKey, pepperedHmac } from "./crypto";
import { getEnv } from "./env";

// Argon2id is @node-rs/argon2's default algorithm (see the unit test that checks the prefix).

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,32}$/, "Use 3–32 letters, numbers, dots, dashes or underscores");

export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters. A few random words is plenty")
  .max(200, "That password is too long");

/** The lock PIN: 2 to 8 digits. Its strength comes from the server's attempt limit. */
export const pinSchema = z.string().regex(/^\d{2,8}$/, "Use 2 to 8 digits");

export function hashPassword(password: string): Promise<string> {
  const env = getEnv();
  return hash(password, { memoryCost: env.ARGON2_MEMORY_KIB, timeCost: env.ARGON2_TIME_COST, parallelism: 1 });
}

let dummyHash: Promise<string> | undefined;

/** Verifies a password. With no stored hash it still does the same work, so timing doesn't reveal usernames. */
export async function verifyPassword(storedHash: string | null | undefined, password: string): Promise<boolean> {
  if (!storedHash) {
    dummyHash ??= hashPassword("natter-dummy-password-for-timing");
    await verify(await dummyHash, password).catch(() => false);
    return false;
  }
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

export function hashPin(pin: string): Promise<string> {
  const env = getEnv();
  return hash(pin, {
    memoryCost: env.PIN_ARGON2_MEMORY_KIB,
    timeCost: env.PIN_ARGON2_TIME_COST,
    parallelism: 1,
    secret: pepperKey("pin"),
  });
}

export async function verifyPin(storedHash: string, pin: string): Promise<boolean> {
  try {
    return await verify(storedHash, pin, { secret: pepperKey("pin") });
  } catch {
    return false;
  }
}

// ---- recovery codes: 50 bits of randomness each, shown once, stored only as keyed hashes ----

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // 32 symbols: no I, L, O, U

export function generateRecoveryCodes(count = 8): string[] {
  return Array.from({ length: count }, () => {
    const bytes = randomBytes(10);
    // 256 is a multiple of 32, so taking the low 5 bits is unbiased.
    const chars = Array.from(bytes, (b) => CROCKFORD[b & 31]!).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

export function normalizeRecoveryCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export function hashRecoveryCode(input: string): string {
  return pepperedHmac("recovery", normalizeRecoveryCode(input));
}

export const recoveryCodeSchema = z
  .string()
  .transform(normalizeRecoveryCode)
  .refine((c) => c.length === 10, "That doesn't look like a recovery code");
