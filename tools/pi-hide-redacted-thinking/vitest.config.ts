import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      exclude: ["**/*.test.ts", "vitest.config.ts"],
      include: ["index.ts", "src/**/*.ts"],
      provider: "v8",
      // coverage-summary.json is generated output that oxfmt would then flag.
      reporter: ["text"],
      thresholds: {
        perFile: true,
        branches: 95,
        functions: 95,
        lines: 95,
        statements: 95,
      },
    },
    mockReset: true,
    restoreMocks: true,
  },
});
