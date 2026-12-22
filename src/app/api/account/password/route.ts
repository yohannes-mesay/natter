import { eq } from "drizzle-orm";
import { z } from "zod";
import { users } from "@/db/schema";
import { hashPassword, passwordSchema } from "@/server/auth";
import { readJson, route } from "@/server/http";
import { requirePassword } from "@/server/reauth";
import { destroyOtherSessions } from "@/server/session";

const body = z.object({ currentPassword: z.string().max(200), newPassword: passwordSchema });

/** Change the password. Every other device is signed out. */
export const POST = route("unlocked", async ({ req, db, auth }) => {
  const { currentPassword, newPassword } = await readJson(req, body);
  await requirePassword(db, auth!.user, currentPassword);
  await db.update(users).set({ passwordHash: await hashPassword(newPassword) }).where(eq(users.id, auth!.user.id));
  await destroyOtherSessions(db, auth!.user.id, auth!.session.id);
  return { ok: true };
});
