/**
 * Playwright global setup: create (if missing), migrate and seed the dedicated
 * `pmos_tracker_e2e_test` DB before the project web server builds and starts.
 * Refuses non-local hosts and any DB name not ending in `_e2e_test`.
 */
import { ensureE2eDatabase, migrateE2eDatabase, seedE2e } from "./db";

export default async function globalSetup(): Promise<void> {
  await ensureE2eDatabase();
  migrateE2eDatabase();
  seedE2e("transition-60");
}
