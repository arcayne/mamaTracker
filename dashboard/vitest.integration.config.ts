import { defineConfig } from "vitest/config";

// Runs against the local Supabase stack. One file at a time: the tests share one database.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.itest.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
