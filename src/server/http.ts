import { z } from "zod";
import { getDb, type Db } from "@/db";
import { now } from "./clock";
import { pepperedHmac } from "./crypto";
import { getEnv } from "./env";
import { KeyMismatchError } from "./keycheck";
import { loadSession, recordActivity, type SessionContext } from "./session";

/** An error the client is allowed to see. Everything else becomes a generic 500. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public extra: Record<string, unknown> = {},
    public headers: Record<string, string> = {},
  ) {
    super(code);
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const MAX_BODY_BYTES = 64 * 1024; // plenty for every form
/** Pages can hold drawings. (Vercel itself stops at 4.5 MB.) */
export const MAX_PAGE_BYTES = 3 * 1024 * 1024;

// ---- cookies ----

export function sessionCookieName(): string {
  return getEnv().secureCookies ? "__Host-natter_session" : "natter_session";
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

/** HttpOnly (scripts can't read it), SameSite=Lax (no cross-site POSTs), Secure + __Host- in production. */
export function sessionCookie(token: string): string {
  const env = getEnv();
  const maxAge = Math.floor(env.SESSION_MAX_DAYS * 24 * 60 * 60);
  return [
    `${sessionCookieName()}=${token}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
    env.secureCookies ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearedSessionCookie(): string {
  return [`${sessionCookieName()}=`, "Path=/", "Max-Age=0", "HttpOnly", "SameSite=Lax", getEnv().secureCookies ? "Secure" : ""]
    .filter(Boolean)
    .join("; ");
}

// ---- request helpers ----

function checkOrigin(req: Request) {
  if (SAFE_METHODS.has(req.method)) return;
  const origin = req.headers.get("origin");
  if (origin) {
    if (origin !== getEnv().APP_ORIGIN) throw new ApiError(403, "bad_origin");
    return;
  }
  if (req.headers.get("sec-fetch-site") === "same-origin") return;
  throw new ApiError(403, "bad_origin");
}

export async function readJson<T>(req: Request, schema: z.ZodType<T>, maxBytes = MAX_BODY_BYTES): Promise<T> {
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) throw new ApiError(415, "json_required");
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new ApiError(413, "too_large");
  const text = await req.text();
  if (text.length > maxBytes) throw new ApiError(413, "too_large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, "invalid", { message: parsed.error.issues[0]?.message ?? "Invalid request", field: parsed.error.issues[0]?.path.join(".") });
  }
  return parsed.data;
}

export function clientIpKey(req: Request): string {
  const ip = req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  return pepperedHmac("ip", ip).slice(0, 24); // keyed hash: raw addresses are never stored
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function sessionState(auth: SessionContext | null) {
  if (!auth) return { authenticated: false as const };
  const env = getEnv();
  return {
    authenticated: true as const,
    locked: auth.locked,
    unlockedUntil: auth.locked ? null : auth.session.unlockedUntil.toISOString(),
    serverNow: now().toISOString(),
    idleMs: env.LOCK_IDLE_MS,
    pinLength: auth.user.pinLength,
    username: auth.user.username,
  };
}

// ---- the route wrapper ----

/**
 * public   – anyone
 * session  – signed in (Level 1); may be locked
 * unlocked – signed in AND unlocked (Level 2); otherwise 423
 */
export type Access = "public" | "session" | "unlocked";

export interface ApiContext<P> {
  req: Request;
  db: Db;
  auth: SessionContext | null;
  params: P;
  /** Set-Cookie headers to attach to the response. */
  cookies: string[];
}

export function route<P = Record<string, never>>(access: Access, handler: (c: ApiContext<P>) => Promise<unknown>) {
  return async (req: Request, ctx?: { params: Promise<P> }): Promise<Response> => {
    const cookies: string[] = [];
    let response: Response;
    try {
      checkOrigin(req);
      const db = await getDb();
      const token = readCookie(req, sessionCookieName());
      let auth = await loadSession(db, token);

      if (access !== "public" && !auth) {
        if (token) cookies.push(clearedSessionCookie());
        throw new ApiError(401, "unauthenticated");
      }
      if (access === "unlocked" && auth?.locked) throw new ApiError(423, "locked");

      // Real user activity (typing, tapping) keeps an open lock open. It never re-opens a lapsed one.
      if (auth && !auth.locked && req.headers.get("x-natter-activity") === "1") {
        const until = await recordActivity(db, auth.session.id);
        if (until) auth = { ...auth, session: { ...auth.session, unlockedUntil: until } };
      }

      const params = ctx ? await ctx.params : ({} as P);
      const result = await handler({ req, db, auth, params, cookies });
      response = result instanceof Response ? result : json(result);
    } catch (e) {
      response = errorResponse(e);
    }
    for (const c of cookies) response.headers.append("set-cookie", c);
    return response;
  };
}

function errorResponse(e: unknown): Response {
  if (e instanceof ApiError) return json({ error: e.code, ...e.extra }, e.status, e.headers);
  if (e instanceof KeyMismatchError) return json({ error: "key_mismatch", message: e.message }, 503);
  if (isMissingTable(e)) {
    return json({ error: "not_migrated", message: "The database has no tables yet. Run: npm run db:migrate" }, 503);
  }
  // Log the kind of failure, never the request, never SQL parameters (they can hold ciphertext/hashes).
  const name = e instanceof Error ? e.name : "Error";
  const message = e instanceof Error ? e.message.split("\n")[0]!.slice(0, 160) : "";
  console.error(`[api] ${name}: ${message}`);
  return json({ error: "server_error" }, 500);
}

export function isMissingTable(e: unknown): boolean {
  const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === "42P01";
}

export function tooManyAttempts(retryAfterSec: number): ApiError {
  return new ApiError(429, "slow_down", { retryAfterSec }, { "retry-after": String(retryAfterSec) });
}
