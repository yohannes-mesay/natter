import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import * as schema from "./schema";

/** Either a node-postgres (Neon) or a PGlite (local dev/tests) database; same query API. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const globalForDb = globalThis as unknown as { __natterDb?: Promise<Db> };

/**
 * DATABASE_URL:
 *   postgres://...   Neon (use the *pooled* connection string at runtime)
 *   pglite://<dir>   embedded Postgres in ./<dir>, for trying the app without Neon
 *   pglite://memory  throw-away in-memory database (tests)
 */
export function getDb(): Promise<Db> {
  globalForDb.__natterDb ??= connect(requiredUrl());
  return globalForDb.__natterDb;
}

function requiredUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is missing (see .env.example)");
  return url;
}

export async function connect(url: string): Promise<Db> {
  if (url.startsWith("pglite:")) {
    const [{ PGlite }, { drizzle: drizzlePglite }] = await Promise.all([
      import("@electric-sql/pglite"),
      import("drizzle-orm/pglite"),
    ]);
    const dir = url.slice("pglite://".length);
    if (dir !== "memory" && dir !== "") mkdirSync(dirname(dir), { recursive: true }); // PGlite won't create parents
    const client = dir === "memory" || dir === "" ? new PGlite() : new PGlite(dir);
    return drizzlePglite(client, { schema }) as unknown as Db;
  }

  const pool = new Pool({
    connectionString: url,
    // Serverless functions are short-lived: keep the pool small and let idle sockets go.
    max: 4,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  // A dropped idle connection must not crash the process.
  pool.on("error", (err) => console.error("[db] idle client error:", err.message));
  return drizzle(pool, { schema }) as unknown as Db;
}

export { schema };
