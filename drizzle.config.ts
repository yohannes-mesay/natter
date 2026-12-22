import { defineConfig } from "drizzle-kit";

// `drizzle-kit generate` only reads the schema and writes SQL into ./drizzle, so it needs no
// database. Migrations are applied by scripts/migrate.ts (npm run db:migrate).
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
});
