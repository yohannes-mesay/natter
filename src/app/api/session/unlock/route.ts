import { z } from "zod";
import { ApiError, clearedSessionCookie, json, readCookie, readJson, route, sessionCookieName, sessionState } from "@/server/http";
import { loadSession, unlockWithPin } from "@/server/session";

const body = z.object({ pin: z.string().max(16) });

/** Level 2: the short PIN. Wrong guesses are limited per session; at the limit you must sign in again. */
export const POST = route("session", async ({ req, db, auth, cookies }) => {
  const { pin } = await readJson(req, body);
  const result = await unlockWithPin(db, auth!, pin);
  if (result.ok) {
    return sessionState(await loadSession(db, readCookie(req, sessionCookieName())));
  }
  if (result.reason === "signed_out") {
    cookies.push(clearedSessionCookie());
    return json({ error: "signed_out" }, 401);
  }
  throw new ApiError(401, "wrong_pin", { attemptsLeft: result.attemptsLeft });
});
