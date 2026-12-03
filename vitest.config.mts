import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/pmos_tracker_test";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    // Automated tests never reach a real LLM (AGENTS.md / SPEC §2).
    env: {
      LLM_PROVIDER: "mock",
      APP_TIMEZONE: "Asia/Seoul",
      DEFAULT_USER_ID: "00000000-0000-0000-0000-000000000001",
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts", "tests/api/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: ["tests/integration/globalSetup.ts"],
          // One shared test database: run files sequentially.
          fileParallelism: false,
          // Test-only values (not secrets). Real values live in .env.local.
          env: {
            DATABASE_URL: TEST_DATABASE_URL,
            DATABASE_SSL: "false",
            APP_PASSCODE: "integration-test-passphrase",
            SESSION_SECRET: "integration-test-session-secret-0123456789abcdef",
            SHORTCUT_API_TOKEN: "integration-shortcut-token-0123456789abcdef0123456789abcdef",
            LLM_TIMEOUT_PARSE_MS: "12000",
            LLM_TIMEOUT_BRIEF_MS: "25000",
          },
        },
      },
    ],
    coverage: {
      provider: "v8",
      // Deterministic engines + PII scrubber must be fully covered (SPEC §4, §9 M2).
      include: ["lib/domain/**/*.ts", "lib/ai/sanitize.ts"],
      exclude: ["lib/domain/types.ts"],
      reporter: ["text", "text-summary"],
      thresholds: {
        perFile: true,
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100,
      },
    },
  },
});
