import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      exclude: ["**/*.test.ts", "vitest.config.ts", "src/harness.ts"],
      include: ["index.ts", "src/**/*.ts"],
      provider: "v8",
      reporter: ["text", "json-summary"],
      thresholds: {
        perFile: true,
        branches: 90,
        functions: 90,
        lines: 90,
        statements: 90,
      },
    },
    mockReset: true,
    restoreMocks: true,
  },
});
