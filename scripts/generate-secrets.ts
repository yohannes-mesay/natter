import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

/**
 * npm run keys:generate            prints fresh secrets (for pasting into Vercel's environment settings)
 * npm run keys:generate -- --local writes .env.local for trying Natter on this computer
 *
 * It refuses to overwrite an existing .env.local: replacing NOTES_KEYS would make every
 * page you have written unreadable.
 */
const b64 = (n: number) => randomBytes(n).toString("base64");
const token = () => randomBytes(18).toString("base64url");

const secrets = {
  NOTES_KEYS: JSON.stringify({ "1": b64(32) }),
  NOTES_KEY_ACTIVE: "1",
  AUTH_PEPPER: b64(32),
  SETUP_TOKEN: token(),
};

if (process.argv.includes("--local")) {
  if (existsSync(".env.local")) {
    console.error(
      ".env.local already exists, so I did not touch it.\n" +
        "Replacing NOTES_KEYS would make every page you've written unreadable.\n" +
        "Delete the file yourself if you really want a fresh start on an empty database.",
    );
    process.exit(1);
  }
  const lines = [
    "# Local development. Uses an embedded database in ./.data (no Neon needed).",
    "DATABASE_URL=pglite://.data/pglite",
    "APP_ORIGIN=http://localhost:3000",
    `NOTES_KEYS='${secrets.NOTES_KEYS}'`,
    `NOTES_KEY_ACTIVE=${secrets.NOTES_KEY_ACTIVE}`,
    `AUTH_PEPPER=${secrets.AUTH_PEPPER}`,
    `SETUP_TOKEN=${secrets.SETUP_TOKEN}`,
    "",
  ];
  writeFileSync(".env.local", lines.join("\n"), { mode: 0o600 });
  console.log("Wrote .env.local (readable only by you).");
  console.log(`Your setup token for the first-run screen is: ${secrets.SETUP_TOKEN}`);
} else {
  console.log("Paste these into your host's environment settings (e.g. Vercel → Settings → Environment Variables).");
  console.log("Mark them Sensitive. Then save a copy of NOTES_KEYS in your password manager.\n");
  for (const [k, v] of Object.entries(secrets)) console.log(`${k}=${v}`);
  console.log("\nYou also need DATABASE_URL (Neon pooled string), DATABASE_URL_UNPOOLED (Neon direct string) and APP_ORIGIN (your site's https address).");
}
