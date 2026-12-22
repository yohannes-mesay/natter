import { cookies } from "next/headers";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { isMissingTable, sessionCookieName, sessionState } from "./http";
import { loadSession } from "./session";

/** The session behind the current page request (for server components). Null if not signed in. */
export async function getCurrentSession() {
  const db = await getDb();
  const token = (await cookies()).get(sessionCookieName())?.value;
  return loadSession(db, token);
}

export async function getCurrentState() {
  return sessionState(await getCurrentSession());
}

export async function anyUserExists(): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select({ id: users.id }).from(users).limit(1);
  return rows.length > 0;
}

export type Gate =
  | { status: "signed_in"; state: Extract<ReturnType<typeof sessionState>, { authenticated: true }> }
  | { status: "needs_login" }
  | { status: "needs_setup" }
  | { status: "not_migrated" };

/** One place that decides where a page request should go. */
export async function authGate(): Promise<Gate> {
  try {
    const auth = await getCurrentSession();
    if (auth) {
      const state = sessionState(auth);
      if (state.authenticated) return { status: "signed_in", state };
    }
    return (await anyUserExists()) ? { status: "needs_login" } : { status: "needs_setup" };
  } catch (e) {
    if (isMissingTable(e)) return { status: "not_migrated" };
    throw e;
  }
}
