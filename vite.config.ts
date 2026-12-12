import { defineConfig } from "vitest/config";

export default defineConfig({
  // dist/ is the library's compiled output (committed); the app and its docs build into site/.
  build: {
    target: "es2023",
    outDir: "site",
    rollupOptions: { input: { app: "index.html", demo: "docs/demo/index.html" } },
  },
  // Playwright owns tests/*.spec.ts; vitest runs the server's in-process tests and the library's.
  test: { include: ["server/**/*.test.ts", "src/**/*.test.ts", "tests/**/*.test.ts"] },
});
