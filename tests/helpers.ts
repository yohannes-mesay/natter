import { randomBytes } from "node:crypto";
import { migrate } from "drizzle-orm/pglite/migrator";
import { connect, type Db } from "@/db";
import { resetEnvForTests } from "@/server/env";
import { setClockForTests } from "@/server/clock";

export const TEST_ORIGIN = "http://localhost:3000";
export const SETUP_TOKEN = "test-setup-token-0123456789";

export const b64 = (bytes = 32) => randomBytes(bytes).toString("base64");

/** Configures process.env for a test file. Cheap Argon2 settings keep the suite fast. */
export function useTestEnv(overrides: Record<string, string> = {}) {
  Object.assign(process.env, {
    DATABASE_URL: "pglite://memory",
    NOTES_KEYS: JSON.stringify({ "1": b64(), "2": b64() }),
    NOTES_KEY_ACTIVE: "1",
    AUTH_PEPPER: b64(),
    SETUP_TOKEN,
    APP_ORIGIN: TEST_ORIGIN,
    LOCK_IDLE_MS: String(20 * 60 * 1000),
    SESSION_SLIDING_DAYS: "30",
    SESSION_MAX_DAYS: "90",
    PIN_MAX_ATTEMPTS: "5",
    ARGON2_MEMORY_KIB: "256",
    ARGON2_TIME_COST: "1",
    PIN_ARGON2_MEMORY_KIB: "256",
    PIN_ARGON2_TIME_COST: "1",
    ...overrides,
  });
  resetEnvForTests();
}

/** A fresh in-memory Postgres with the real migrations applied. */
export async function freshDb(): Promise<Db> {
  const db = await connect("pglite://memory");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await migrate(db as any, { migrationsFolder: "./drizzle" });
  return db;
}

/** A controllable clock. `advance` moves it forward; returns the clock for chaining. */
export function fakeClock(start = new Date("2026-12-15T09:00:00.000Z")) {
  let current = start.getTime();
  setClockForTests(() => new Date(current));
  return {
    advance(ms: number) {
      current += ms;
    },
    set(date: Date) {
      current = date.getTime();
    },
    get time() {
      return new Date(current);
    },
    restore() {
      setClockForTests(null);
    },
  };
}

export const MIN = 60 * 1000;
export const DAY = 24 * 60 * MIN;
