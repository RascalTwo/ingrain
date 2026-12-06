import { defineConfig } from "vitest/config";

export default defineConfig({
  build: { target: "es2023" },
  // Playwright owns tests/*.spec.ts; vitest runs the server's in-process tests.
  test: { include: ["server/**/*.test.ts"] },
});
