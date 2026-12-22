import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { recoveryCodes } from "@/db/schema";
import { generateRecoveryCodes, hashRecoveryCode } from "@/server/auth";
import { readJson, route } from "@/server/http";
import { requirePassword } from "@/server/reauth";

const body = z.object({ password: z.string().max(200) });

/** How many unused recovery codes are left. */
export const GET = route("unlocked", async ({ db, auth }) => {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, auth!.user.id), isNull(recoveryCodes.usedAt)));
  return { remaining: row?.n ?? 0 };
});

/** Replace all recovery codes with 8 new ones (the old ones stop working). Asks for the password. */
export const POST = route("unlocked", async ({ req, db, auth }) => {
  const { password } = await readJson(req, body);
  await requirePassword(db, auth!.user, password);
  const codes = generateRecoveryCodes(8);
  await db.transaction(async (tx) => {
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, auth!.user.id));
    await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId: auth!.user.id, codeHash: hashRecoveryCode(c) })));
  });
  return { recoveryCodes: codes };
});
