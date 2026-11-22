import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["service/test/**/*.test.ts", "agent/test/**/*.test.ts", "test/**/*.test.ts"],
    passWithNoTests: true,
    testTimeout: 30_000,
  },
});
