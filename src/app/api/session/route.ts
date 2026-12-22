import { route, sessionState } from "@/server/http";

/** Where am I? Signed in? Locked? When does the lock close? */
export const GET = route("public", async ({ auth }) => sessionState(auth));
