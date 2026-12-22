import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import { readCookie, readJson, route, sessionCookieName, sessionState } from "@/server/http";
import { finishAuthentication } from "@/server/passkeys";
import { loadSession } from "@/server/session";

const body = z.object({
  response: z.looseObject({ id: z.string().max(1024), rawId: z.string().max(1024), type: z.literal("public-key"), response: z.looseObject({}) }),
});

/** Level 2 by fingerprint: a verified passkey opens the lock the same way a correct PIN does. */
export const POST = route("session", async ({ req, db, auth }) => {
  const { response } = await readJson(req, body);
  await finishAuthentication(db, auth!, response as unknown as AuthenticationResponseJSON);
  return sessionState(await loadSession(db, readCookie(req, sessionCookieName())));
});
