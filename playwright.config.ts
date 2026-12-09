import { defineConfig } from "@playwright/test";

const PORT = 3100;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 360, height: 740 }, // small Android phone
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  },
  webServer: {
    command: `npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      // Test-only values. The fake AI is ignored when NODE_ENV=production.
      SCAN_FAKE: "not_found",
      STORE_PASSCODE: "test-pass-1234",
      SESSION_SECRET: "test-secret-test-secret-test-secret-1234",
      GEMINI_API_KEY: "",
      ANTHROPIC_API_KEY: "",
    },
  },
});
