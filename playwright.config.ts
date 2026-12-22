import { defineConfig } from "@playwright/test";
import { BASE_URL, E2E_PORT, e2eServerEnv } from "./tests/e2e/env";

/**
 * Blind E2E (M4). Builds and starts its own production server on :3001 against
 * the dedicated `pmos_tracker_e2e_test` DB. Never binds :3000 (the owner's dev
 * preview) and never touches the dev DB.
 *
 * The web server is project-scoped so it starts AFTER globalSetup has created,
 * migrated and seeded the E2E DB.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /.*\.spec\.ts$/,
  globalSetup: "./tests/e2e/global-setup.ts",
  outputDir: "./test-results/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    browserName: "chromium",
    viewport: { width: 390, height: 844 },
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
    serviceWorkers: "block",
    permissions: ["clipboard-read", "clipboard-write"],
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium-390x844",
      use: { browserName: "chromium" },
      webServer: {
        command: `npx next build && npx next start -p ${E2E_PORT}`,
        url: `${BASE_URL}/api/health`,
        reuseExistingServer: false,
        timeout: 600_000,
        stdout: "ignore",
        stderr: "pipe",
        env: e2eServerEnv(),
      },
    },
  ],
});
