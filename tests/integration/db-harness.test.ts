import { afterAll, describe, expect, it } from "vitest";
import { getPool } from "@/db";

describe("integration harness", () => {
  afterAll(async () => {
    await getPool().end();
  });

  it("connects to the dedicated *_test database with migrations applied", async () => {
    const pool = getPool();
    const db = await pool.query<{ name: string }>("SELECT current_database() AS name");
    expect(db.rows[0].name).toMatch(/_test$/);
    const applied = await pool.query<{ filename: string }>("SELECT filename FROM schema_migrations ORDER BY filename");
    expect(applied.rows.map((r) => r.filename)).toContain("001_init.sql");
  });
});
