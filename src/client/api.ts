/** A reply from the server that wasn't a success. Network failures are plain TypeErrors instead. */
export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    public data: any,
  ) {
    super(code);
  }
}

interface Options {
  body?: unknown;
  /** True for requests caused by the user doing something: they keep the 20-minute lock open. */
  activity?: boolean;
  keepalive?: boolean;
}

export const EVT_LOCKED = "natter:locked";
export const EVT_SIGNED_OUT = "natter:signed-out";

export async function api<T = unknown>(method: string, path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.activity) headers["x-natter-activity"] = "1";

  const res = await fetch(path, {
    method,
    headers,
    credentials: "same-origin",
    cache: "no-store",
    keepalive: opts.keepalive,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // The server is the source of truth for both security levels; tell the rest of the app.
    if (res.status === 423 && typeof window !== "undefined") window.dispatchEvent(new Event(EVT_LOCKED));
    if (res.status === 401 && data?.error === "unauthenticated" && typeof window !== "undefined") {
      window.dispatchEvent(new Event(EVT_SIGNED_OUT));
    }
    throw new ApiFailure(res.status, data?.error ?? "error", data);
  }
  return data as T;
}

/** A friendly sentence for an error, for forms. */
export function describeError(e: unknown): string {
  if (e instanceof ApiFailure) {
    switch (e.code) {
      case "invalid_credentials":
        return "That username and password don't match.";
      case "slow_down":
        return `Too many tries. Please wait ${formatWait(e.data?.retryAfterSec)} and try again.`;
      case "wrong_password":
        return "That password isn't right.";
      case "invalid_code":
        return "That username and recovery code don't match. Check both: the username is the one you chose at setup.";
      case "bad_setup_token":
        return "That setup token isn't right. It's the SETUP_TOKEN from your server's settings.";
      case "already_set_up":
        return "Natter is already set up. Sign in instead.";
      case "key_mismatch":
        return "The server's encryption key doesn't match this database. Nothing was saved.";
      case "not_migrated":
        return "The database isn't set up yet. Run: npm run db:migrate";
      case "invalid":
        return e.data?.message ?? "Please check what you entered.";
      case "passkey_rejected":
        return "That fingerprint couldn't be verified. Use your PIN instead.";
      case "challenge_expired":
        return "That took too long. Please try again.";
      case "too_many_passkeys":
        return "You've reached the limit of 5 fingerprints. Remove one first.";
      case "passkey_exists":
        return "This phone is already added.";
      case "bad_origin":
        return "This address doesn't match the app's configured address (APP_ORIGIN).";
      default:
        return "Something went wrong. Please try again.";
    }
  }
  return "Can't reach the server. Check your connection.";
}

function formatWait(sec?: number): string {
  if (!sec) return "a moment";
  if (sec < 90) return `${sec} seconds`;
  return `${Math.ceil(sec / 60)} minutes`;
}
