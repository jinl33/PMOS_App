import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/api/**/*.test.ts"],
    // Automated tests never reach a real LLM (AGENTS.md / SPEC §2).
    env: {
      LLM_PROVIDER: "mock",
      APP_TIMEZONE: "Asia/Seoul",
      DEFAULT_USER_ID: "00000000-0000-0000-0000-000000000001",
    },
  },
});
