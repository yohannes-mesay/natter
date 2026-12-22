import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadEnvFiles } from "./env";

loadEnvFiles();

/** npm run db:migrate: creates or updates the tables. Safe to run again. */
async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error("Set DATABASE_URL (and, for Neon, DATABASE_URL_UNPOOLED) in .env.local first.");

  if (url.startsWith("pglite:")) {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    const dir = url.slice("pglite://".length);
    mkdirSync(dirname(dir), { recursive: true });
    const client = new PGlite(dir);
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
    await client.close();
    console.log(`Database ready (embedded, in ${dir}).`);
    return;
  }

  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
    const host = new URL(url).host;
    console.log(`Database ready (${host}).`);
    if (host.includes("-pooler")) {
      console.log("Note: that looks like Neon's pooled address. Migrations are safer on the direct one (DATABASE_URL_UNPOOLED).");
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(`Migration failed: ${(e as Error).message}`);
  process.exit(1);
});
