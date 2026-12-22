import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { meta, users } from "@/db/schema";
import { sealKeyCheck, verifyKeyCheck } from "./crypto";

/**
 * Guards against the worst failure of server-side encryption: deploying with a different
 * (or missing) NOTES_KEYS and silently writing new notes under a key that can't read the old ones.
 * Setup stores an encrypted canary; before any note is written the app proves it can open it.
 */

export class KeyMismatchError extends Error {
  constructor() {
    super(
      "The configured NOTES_KEYS cannot open the data already in this database. Refusing to write notes. " +
        "Restore the original key, or see README.md → 'If you lose the key'.",
    );
    this.name = "KeyMismatchError";
  }
}

const healthy = new WeakSet<object>();

export async function writeKeyCheck(db: Db): Promise<void> {
  const { value, keyVersion } = sealKeyCheck();
  await db.insert(meta).values({ key: "key_check", value, keyVersion }).onConflictDoNothing();
}

export async function assertKeyHealthy(db: Db): Promise<void> {
  if (healthy.has(db)) return;
  const [row] = await db.select().from(meta).where(eq(meta.key, "key_check")).limit(1);
  if (row) {
    if (!verifyKeyCheck(row.value, row.keyVersion)) throw new KeyMismatchError();
  } else {
    const [anyUser] = await db.select({ id: users.id }).from(users).limit(1);
    if (anyUser) throw new KeyMismatchError(); // users exist but the canary is gone
  }
  healthy.add(db);
}
