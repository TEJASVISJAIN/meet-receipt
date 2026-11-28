import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    globalSetup: ["./tests/global-setup.ts"],
    setupFiles: ["./tests/setup.ts"],
    fileParallelism: false,
    env: {
      DATABASE_URL: "postgres://localhost:5432/meet_receipt_test",
      SESSION_SECRET: "test-secret-at-least-32-characters-long!!",
      APP_URL: "http://localhost:3000",
    },
  },
});
