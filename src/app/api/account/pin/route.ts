import { eq } from "drizzle-orm";
import { z } from "zod";
import { sessions, users } from "@/db/schema";
import { hashPin, pinSchema } from "@/server/auth";
import { readJson, route } from "@/server/http";
import { requirePassword } from "@/server/reauth";

const body = z.object({ password: z.string().max(200), newPin: pinSchema });

/** Change the lock PIN (2–8 digits). Asks for the password. */
export const POST = route("unlocked", async ({ req, db, auth }) => {
  const { password, newPin } = await readJson(req, body);
  await requirePassword(db, auth!.user, password);
  await db.update(users).set({ pinHash: await hashPin(newPin), pinLength: newPin.length }).where(eq(users.id, auth!.user.id));
  await db.update(sessions).set({ pinFailures: 0 }).where(eq(sessions.userId, auth!.user.id));
  return { ok: true, pinLength: newPin.length };
});
