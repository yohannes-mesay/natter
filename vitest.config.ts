import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts"],
    // Each test file gets its own module registry, so its own in-memory database.
    isolate: true,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
