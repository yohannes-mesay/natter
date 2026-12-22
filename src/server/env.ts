import { z } from "zod";

/**
 * All configuration comes from environment variables, validated once and lazily, so
 * `next build` works without secrets but a misconfigured server fails loudly on first use.
 */

const base64Key = (label: string) =>
  z
    .string()
    .min(1, `${label} is missing`)
    .refine((v) => Buffer.from(v, "base64").length >= 32, `${label} must decode to at least 32 bytes`);

const schema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is missing"),
  /** JSON key ring, e.g. {"1":"<base64 32 bytes>"}. Old keys stay here so old notes still decrypt. */
  NOTES_KEYS: z.string().min(1, "NOTES_KEYS is missing"),
  NOTES_KEY_ACTIVE: z.coerce.number().int().min(1).max(32000),
  AUTH_PEPPER: base64Key("AUTH_PEPPER"),
  SETUP_TOKEN: z.string().min(16, "SETUP_TOKEN must be at least 16 characters"),
  APP_ORIGIN: z.string().url(),

  LOCK_IDLE_MS: z.coerce.number().int().min(1000).default(20 * 60 * 1000),
  SESSION_SLIDING_DAYS: z.coerce.number().min(0.0001).default(30),
  SESSION_MAX_DAYS: z.coerce.number().min(0.0001).default(90),
  PIN_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),

  // Argon2id cost for the account password. Tests lower these so they run fast.
  ARGON2_MEMORY_KIB: z.coerce.number().int().min(8).default(65536),
  ARGON2_TIME_COST: z.coerce.number().int().min(1).default(3),
  // The PIN only has a handful of combinations, so its security comes from the attempt
  // limit, not the hash cost. A lighter hash keeps unlocking instant.
  PIN_ARGON2_MEMORY_KIB: z.coerce.number().int().min(8).default(19456),
  PIN_ARGON2_TIME_COST: z.coerce.number().int().min(1).default(2),
});

export type Env = z.infer<typeof schema> & {
  keyRing: Map<number, Buffer>;
  pepper: Buffer;
  secureCookies: boolean;
};

let cached: Env | undefined;

export function getEnv(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join(".") || "env"}: ${i.message}`).join("\n");
    throw new Error(`Natter is not configured correctly. Check your environment (see .env.example):\n${problems}`);
  }
  const data = parsed.data;

  let ringJson: unknown;
  try {
    ringJson = JSON.parse(data.NOTES_KEYS);
  } catch {
    throw new Error('NOTES_KEYS must be JSON like {"1":"<base64 32 bytes>"}');
  }
  const ring = new Map<number, Buffer>();
  for (const [version, b64] of Object.entries(z.record(z.string(), z.string()).parse(ringJson))) {
    const key = Buffer.from(b64, "base64");
    if (key.length < 32) throw new Error(`NOTES_KEYS entry ${version} must decode to at least 32 bytes`);
    ring.set(Number(version), key);
  }
  if (!ring.has(data.NOTES_KEY_ACTIVE)) {
    throw new Error(`NOTES_KEY_ACTIVE=${data.NOTES_KEY_ACTIVE} is not present in NOTES_KEYS`);
  }
  if (data.SESSION_MAX_DAYS < data.SESSION_SLIDING_DAYS) {
    throw new Error("SESSION_MAX_DAYS must be at least SESSION_SLIDING_DAYS");
  }

  cached = {
    ...data,
    APP_ORIGIN: data.APP_ORIGIN.replace(/\/+$/, ""),
    keyRing: ring,
    pepper: Buffer.from(data.AUTH_PEPPER, "base64"),
    secureCookies: data.APP_ORIGIN.startsWith("https://"),
  };
  return cached;
}

/** Test helper: forget the cached configuration so the next getEnv() re-reads process.env. */
export function resetEnvForTests() {
  cached = undefined;
}
