import { existsSync } from "node:fs";

/** Loads .env.local then .env (like Next does), without overriding variables already set. */
export function loadEnvFiles() {
  for (const file of [".env.local", ".env"]) {
    if (existsSync(file)) {
      try {
        process.loadEnvFile(file);
      } catch (e) {
        console.warn(`Could not read ${file}: ${(e as Error).message}`);
      }
    }
  }
}
