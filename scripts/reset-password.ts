import { createInterface } from "node:readline";
import { eq } from "drizzle-orm";
import { loadEnvFiles } from "./env";

/**
 * npm run account:reset
 *
 * Forgot your password and your recovery codes? Run this on your own computer. It talks straight to the
 * database, so it needs DATABASE_URL (or DATABASE_URL_UNPOOLED) and the same AUTH_PEPPER as the site, in
 * .env.local. Anyone who has those already controls everything, so this opens no new way in.
 *
 * It shows your username, sets a new password (and optionally a new PIN), and signs out every device.
 */
loadEnvFiles();

const lines: string[] = [];
let waiting: ((line: string) => void) | null = null;
let hidden = false;
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
// Don't echo passwords while they're typed.
const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
const write = out._writeToOutput?.bind(rl);
if (write) out._writeToOutput = (s: string) => (hidden && !s.startsWith("\r\n") && !s.includes(":") ? undefined : write(s));
rl.on("line", (l) => (waiting ? (waiting(l), (waiting = null)) : lines.push(l)));

function ask(question: string, secret = false): Promise<string> {
  hidden = secret;
  process.stdout.write(question);
  return new Promise((resolve) => {
    const take = (l: string) => {
      hidden = false;
      if (secret && process.stdin.isTTY) process.stdout.write("\n");
      resolve(l.trim());
    };
    const queued = lines.shift();
    if (queued !== undefined) take(queued);
    else waiting = take;
  });
}

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error("Put DATABASE_URL (your Neon connection string) in .env.local first.");
  const { connect } = await import("../src/db");
  const { users, sessions, throttle } = await import("../src/db/schema");
  const { hashPassword, hashPin, passwordSchema, pinSchema } = await import("../src/server/auth");
  const db = await connect(url);

  const all = await db.select({ id: users.id, username: users.username }).from(users);
  if (!all.length) throw new Error("There is no account in this database yet. Open /setup on your site to create it.");
  const user = all[0]!;
  console.log(`\nYour username is: ${user.username}\n`);

  let password = "";
  for (;;) {
    password = await ask("New password (at least 10 characters): ", true);
    const ok = passwordSchema.safeParse(password);
    if (!ok.success) {
      console.log(ok.error.issues[0]?.message);
      continue;
    }
    if ((await ask("Same password again: ", true)) === password) break;
    console.log("Those didn't match. Let's try again.");
  }
  let pin = "";
  for (;;) {
    pin = await ask("New PIN, 2 to 8 digits (press Enter to keep your current PIN): ", true);
    if (!pin || pinSchema.safeParse(pin).success) break;
    console.log("Use 2 to 8 digits.");
  }

  await db
    .update(users)
    .set({ passwordHash: await hashPassword(password), ...(pin ? { pinHash: await hashPin(pin), pinLength: pin.length } : {}) })
    .where(eq(users.id, user.id));
  await db.delete(sessions).where(eq(sessions.userId, user.id)); // every device signs in again
  await db.delete(throttle); // and nobody is kept waiting by earlier wrong guesses
  console.log(`\nDone. Sign in as "${user.username}" with your new password${pin ? " and use your new PIN" : ""}. Every device was signed out.`);
}

main()
  .catch((e) => {
    console.error(`\n${(e as Error).message.replace(/npg_[A-Za-z0-9]+/g, "***")}`);
    process.exitCode = 1;
  })
  .finally(() => {
    rl.close();
    setTimeout(() => process.exit(), 50).unref();
  });
