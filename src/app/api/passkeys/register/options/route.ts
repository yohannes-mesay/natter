import { z } from "zod";
import { readJson, route } from "@/server/http";
import { beginRegistration } from "@/server/passkeys";
import { requirePassword } from "@/server/reauth";

const body = z.object({ password: z.string().max(200) });

/** Step 1 of adding fingerprint unlock. Needs the password, like changing the PIN does. */
export const POST = route("unlocked", async ({ req, db, auth }) => {
  const { password } = await readJson(req, body);
  await requirePassword(db, auth!.user, password);
  return beginRegistration(db, auth!);
});
