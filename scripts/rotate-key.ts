import { loadEnvFiles } from "./env";

loadEnvFiles();

/**
 * npm run keys:rotate
 *
 * 1. Add a new key to NOTES_KEYS and KEEP the old one, e.g. {"1":"...","2":"..."}
 * 2. Set NOTES_KEY_ACTIVE=2 (in your host's settings too)
 * 3. Run this. It re-encrypts every page still under an older key.
 * 4. Only when it reports "0 still on an older key", and you have a fresh backup, may the old key be retired.
 */
async function main() {
  const { getDb } = await import("../src/db");
  const { rotateNotes } = await import("../src/server/rotate");
  const r = await rotateNotes(await getDb());
  console.log(`Moved ${r.moved} page(s) to key ${r.active}. ${r.skipped} changed while running. ${r.left} still on an older key.`);
  if (r.left > 0) console.log("Run it again; do not retire the old key yet.");
  process.exit(0);
}

main().catch((e) => {
  console.error(`Rotation failed: ${(e as Error).message}`);
  process.exit(1);
});
