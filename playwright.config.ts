import { defineConfig, devices } from "@playwright/test";

const PORT = 3200;
const ORIGIN = `http://localhost:${PORT}`;

/**
 * Browser tests run a real production build against a throwaway embedded database
 * (never your real notes) with the quick lock shortened to 8 seconds.
 * The keys below are fixed test values, not secrets.
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: ORIGIN,
    channel: "chrome", // the Chrome already on this machine; nothing to download
    trace: "retain-on-failure",
    ...devices["Pixel 7"],
  },
  webServer: {
    command: "rm -rf .data/e2e && npm run db:migrate && npx next build && npx next start -p " + PORT,
    url: `${ORIGIN}/api/session`,
    timeout: 300_000,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: "pglite://.data/e2e/db",
      DATABASE_URL_UNPOOLED: "pglite://.data/e2e/db", // never the real database from .env.local
      APP_ORIGIN: ORIGIN,
      NOTES_KEYS: JSON.stringify({ "1": Buffer.alloc(32, 7).toString("base64") }),
      NOTES_KEY_ACTIVE: "1",
      AUTH_PEPPER: Buffer.alloc(32, 9).toString("base64"),
      SETUP_TOKEN: "e2e-setup-token-0123456789",
      LOCK_IDLE_MS: "8000",
    },
  },
});
