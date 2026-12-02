import { describe, expect, it } from "vitest";
import { AMBIGUOUS_DATABASE_HOST, getDatabaseHost, isLocalDatabaseHost, resolvePgConfig } from "@/db";

const LOCAL = "postgresql://postgres:postgres@localhost:5432/pmos_tracker";
const NEON = "postgresql://user:pw@ep-calm-sea-123456-pooler.ap-southeast-1.aws.neon.tech/pmos_tracker";
const REMOTE = "postgresql://user:pw@db.example.com:5432/app";

describe("resolvePgConfig", () => {
  it("local Docker: no SSL, URL untouched, max 10", () => {
    expect(resolvePgConfig(LOCAL, "auto")).toEqual({
      connectionString: LOCAL,
      ssl: false,
      max: 10,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
    });
  });

  it.each(["127.0.0.1", "[::1]"])("loopback %s: no SSL in auto mode", (host) => {
    expect(resolvePgConfig(`postgresql://u:p@${host}:5432/db`, "auto").ssl).toBe(false);
  });

  it("sslmode=require: SSL on with verification, param stripped", () => {
    const cfg = resolvePgConfig(`${REMOTE}?sslmode=require`, "auto");
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(cfg.connectionString).toBe(REMOTE);
    expect(cfg.connectionString).not.toContain("sslmode");
    expect(cfg.max).toBe(10);
  });

  it.each(["verify-ca", "verify-full", "REQUIRE"])("sslmode=%s turns SSL on in auto mode", (mode) => {
    expect(resolvePgConfig(`${REMOTE}?sslmode=${mode}`, "auto").ssl).toEqual({ rejectUnauthorized: true });
  });

  it.each(["disable", "allow", "prefer"])("sslmode=%s on a non-Neon host leaves SSL off in auto mode", (mode) => {
    const cfg = resolvePgConfig(`${REMOTE}?sslmode=${mode}`, "auto");
    expect(cfg.ssl).toBe(false);
    expect(cfg.connectionString).toBe(REMOTE);
  });

  it("*.neon.tech without sslmode: SSL on, max 5", () => {
    const cfg = resolvePgConfig(NEON, "auto");
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(cfg.max).toBe(5);
    expect(cfg.connectionString).toBe(NEON);
  });

  it("Neon with sslmode=require&channel_binding=require: SSL on, sslmode stripped, channel_binding kept", () => {
    const cfg = resolvePgConfig(`${NEON}?sslmode=require&channel_binding=require`, "auto");
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(cfg.connectionString).toBe(`${NEON}?channel_binding=require`);
  });

  it('DATABASE_SSL="false" overrides Neon and sslmode=require', () => {
    expect(resolvePgConfig(NEON, "false").ssl).toBe(false);
    const cfg = resolvePgConfig(`${NEON}?sslmode=require`, "false");
    expect(cfg.ssl).toBe(false);
    expect(cfg.connectionString).toBe(NEON);
    expect(cfg.max).toBe(5);
  });

  it('DATABASE_SSL="true" forces SSL on, even for localhost', () => {
    expect(resolvePgConfig(LOCAL, "true").ssl).toEqual({ rejectUnauthorized: true });
    expect(resolvePgConfig(`${REMOTE}?sslmode=disable`, "true").ssl).toEqual({ rejectUnauthorized: true });
  });

  it("?ssl=0 / ?ssl=false can never silently disable TLS (param stripped)", () => {
    for (const value of ["0", "false"]) {
      const neon = resolvePgConfig(`${NEON}?ssl=${value}`, "auto");
      expect(neon.ssl).toEqual({ rejectUnauthorized: true });
      expect(neon.connectionString).toBe(NEON);

      const forced = resolvePgConfig(`${LOCAL}?ssl=${value}`, "true");
      expect(forced.ssl).toEqual({ rejectUnauthorized: true });
      expect(forced.connectionString).toBe(LOCAL);

      const remoteRequire = resolvePgConfig(`${REMOTE}?sslmode=require&ssl=${value}`, "auto");
      expect(remoteRequire.ssl).toEqual({ rejectUnauthorized: true });
      expect(remoteRequire.connectionString).toBe(REMOTE);
    }
  });

  it("?ssl=true|1 turns SSL on in auto mode only; DATABASE_SSL=false still wins", () => {
    expect(resolvePgConfig(`${REMOTE}?ssl=true`, "auto")).toMatchObject({
      ssl: { rejectUnauthorized: true },
      connectionString: REMOTE,
    });
    expect(resolvePgConfig(`${REMOTE}?ssl=1`, "auto").ssl).toEqual({ rejectUnauthorized: true });
    expect(resolvePgConfig(`${REMOTE}?ssl=true`, "false")).toMatchObject({ ssl: false, connectionString: REMOTE });
    expect(resolvePgConfig(`${LOCAL}?ssl=0`, "auto")).toMatchObject({ ssl: false, connectionString: LOCAL });
  });

  it("uses the LAST sslmode when repeated (pg-connection-string semantics)", () => {
    expect(resolvePgConfig(`${REMOTE}?sslmode=disable&sslmode=require`, "auto").ssl).toEqual({
      rejectUnauthorized: true,
    });
    expect(resolvePgConfig(`${REMOTE}?sslmode=disable&sslmode=require`, "auto").connectionString).toBe(REMOTE);
  });

  it("strips every SSL file/compat param and preserves all other params in order", () => {
    const url =
      `${REMOTE}?application_name=pmos&sslmode=require&connect_timeout=10` +
      `&sslrootcert=%2Ftmp%2Fca.pem&sslcert=%2Ftmp%2Fc.pem&sslkey=%2Ftmp%2Fk.pem&uselibpqcompat=true&options=-c%20search_path%3Dpublic`;
    const cfg = resolvePgConfig(url, "auto");
    const parsed = new URL(cfg.connectionString);
    expect([...parsed.searchParams.keys()]).toEqual(["application_name", "connect_timeout", "options"]);
    expect(parsed.searchParams.get("application_name")).toBe("pmos");
    expect(parsed.searchParams.get("connect_timeout")).toBe("10");
    expect(parsed.searchParams.get("options")).toBe("-c search_path=public");
    for (const p of ["sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat", "ssl="]) {
      expect(cfg.connectionString).not.toContain(p);
    }
  });

  it("keeps credentials with special characters intact", () => {
    const url = "postgresql://user:p%40ss%2Fw%3Ard@db.example.com:5432/app?sslmode=require";
    const cfg = resolvePgConfig(url, "auto");
    expect(cfg.connectionString).toBe("postgresql://user:p%40ss%2Fw%3Ard@db.example.com:5432/app");
  });

  it("passes a non-URL connection string through unchanged", () => {
    expect(resolvePgConfig("not a url", "auto")).toMatchObject({ connectionString: "not a url", ssl: false, max: 10 });
    expect(resolvePgConfig("not a url", "true").ssl).toEqual({ rejectUnauthorized: true });
  });
});

describe("database host helpers (seed safety guard)", () => {
  it.each([
    [LOCAL, "localhost", true],
    ["postgresql://u:p@LOCALHOST/db", "localhost", true],
    ["postgresql://u:p@127.0.0.1:5432/db", "127.0.0.1", true],
    ["postgresql://u:p@[::1]:5432/db", "::1", true],
    [NEON, "ep-calm-sea-123456-pooler.ap-southeast-1.aws.neon.tech", false],
    [REMOTE, "db.example.com", false],
    ["postgresql://u:p@localhost/db?host=evil.neon.tech", "evil.neon.tech", false],
    ["postgresql://u:p@db.example.com/db?host=localhost", "localhost", true],
    ["postgresql://u:p@localhost/db?host=", "localhost", true],
    ["postgresql://u:p@localhost/db?host=localhost&host=evil.neon.tech", AMBIGUOUS_DATABASE_HOST, false],
    ["postgresql://u:p@localhost/db?host=evil.neon.tech&host=localhost", AMBIGUOUS_DATABASE_HOST, false],
    ["postgresql://u:p@localhost/db?host=localhost&host=localhost", AMBIGUOUS_DATABASE_HOST, false],
    ["postgresql://u:p@localhost.evil.com/db", "localhost.evil.com", false],
    ["postgresql://u:p@127.0.0.2/db", "127.0.0.2", false],
  ])("%s → host %s (local=%s)", (url, host, local) => {
    expect(getDatabaseHost(url)).toBe(host);
    expect(isLocalDatabaseHost(getDatabaseHost(url))).toBe(local);
  });

  it("SSL/pool decisions follow the host pg actually dials (last host= param)", () => {
    expect(resolvePgConfig(`${LOCAL}?host=localhost&host=b.neon.tech`, "auto")).toMatchObject({
      ssl: { rejectUnauthorized: true },
      max: 5,
    });
    expect(resolvePgConfig(`${NEON}?host=localhost`, "auto")).toMatchObject({ ssl: false, max: 10 });
  });

  it("treats an unparseable URL as non-local", () => {
    expect(getDatabaseHost("not a url")).toBeNull();
    expect(isLocalDatabaseHost(null)).toBe(false);
  });
});
