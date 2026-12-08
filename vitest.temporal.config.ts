import path from "node:path";
import { defineConfig } from "vitest/config";

// Temporal workflow tests: need the Temporal test server, downloaded on first run.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["src/temporal/**/*.itest.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
