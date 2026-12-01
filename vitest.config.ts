import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Unit tests must never reach the real Lever API or the Keychain.
    env: { LEVER_API_KEY: "" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts"],
      reporter: ["text", "html"],
      thresholds: { lines: 90, functions: 90, branches: 80, statements: 90 },
    },
  },
});
