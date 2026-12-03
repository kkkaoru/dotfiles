import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["index.ts", "src/**/*.ts", "eval/**/*.ts"],
      // The eval CLI entry spawns pi, so real A/B runs exercise it rather than unit tests.
      exclude: ["**/*.test.ts", "eval/fixtures/**", "eval/ab.ts"],
      thresholds: {
        lines: 95,
        functions: 95,
        branches: 95,
        statements: 95,
        perFile: true,
      },
    },
  },
});
