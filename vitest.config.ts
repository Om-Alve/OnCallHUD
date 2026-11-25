import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["{packages,apps,demo}/*/src/**/*.test.ts"],
    passWithNoTests: true,
  },
});
