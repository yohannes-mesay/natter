import { route } from "@/server/http";
import { beginAuthentication } from "@/server/passkeys";

/** Asks for a fingerprint challenge. 404 "no_passkey" means this account has none (so the app shows only the PIN pad). */
export const POST = route("session", async ({ db, auth }) => beginAuthentication(db, auth!));
