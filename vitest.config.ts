import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src"), "server-only": path.resolve(__dirname, "src/test/empty.ts") } },
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgresql://postgres@localhost:5433/namma_test",
      AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
    },
    // Tests share one Postgres; each creates its own business, but running files one at a time keeps timing-sensitive tests steady.
    fileParallelism: false,
    include: ["src/**/*.test.ts"],
  },
});
