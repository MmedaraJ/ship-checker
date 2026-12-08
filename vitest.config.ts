import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    // Unit tests only. Temporal workflow tests need a test server: `npm run test:temporal`.
    include: ["src/**/*.test.ts"],
  },
});
