import { route } from "@/server/http";
import { listPasskeys } from "@/server/passkeys";

export const GET = route("unlocked", async ({ db, auth }) => ({ passkeys: await listPasskeys(db, auth!.user.id) }));
