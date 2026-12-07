import { describe, expect, it, vi } from "vitest";

import { createDatabase, poolConfig, sqlText } from "@/server/db/database";

// A pool that records what it is asked to run.
function fakePool({ failOn = null as string | null, rollbackFails = false } = {}) {
  const calls: Array<{ on: "pool" | "client"; text: string; values?: unknown[] }> = [];
  const release = vi.fn();
  const answer = (text: string) => {
    if (failOn && text.includes(failOn)) {
      throw Object.assign(new Error("duplicate key value violates unique constraint"), {
        code: "23505",
        constraint: "accounts_pkey",
      });
    }

    return { rows: [{ text }] };
  };
  const client = {
    query: vi.fn(async (text: string, values?: unknown[]) => {
      calls.push({ on: "client", text, values });

      if (text === "ROLLBACK" && rollbackFails) {
        throw new Error("connection lost");
      }

      return answer(text);
    }),
    release,
  };
  const pool = {
    query: vi.fn(async (text: string, values?: unknown[]) => {
      calls.push({ on: "pool", text, values });

      return answer(text);
    }),
    connect: vi.fn(async () => client),
  };

  return { calls, pool, release };
}

describe("the app's Postgres client", () => {
  it("sends tagged values as parameters, never in the text", () => {
    const tag = (strings: TemplateStringsArray, ...values: unknown[]) => sqlText(strings, values);
    const name = "Robert'); DROP TABLE accounts;--";

    expect(tag`SELECT * FROM accounts WHERE name = ${name} AND role = ${"admin"}`).toEqual({
      text: "SELECT * FROM accounts WHERE name = $1 AND role = $2",
      values: [name, "admin"],
    });
    expect(tag`SELECT 1`).toEqual({ text: "SELECT 1", values: [] });
  });

  it("runs a tagged query only when awaited, once, and gives its rows", async () => {
    const { calls, pool } = fakePool();
    const sql = createDatabase(pool as never);
    const query = sql`SELECT id FROM accounts WHERE id = ${"a"}`;

    expect(calls).toEqual([]);
    await expect(query).resolves.toEqual([{ text: "SELECT id FROM accounts WHERE id = $1" }]);
    await query;
    expect(calls).toEqual([{ on: "pool", text: "SELECT id FROM accounts WHERE id = $1", values: ["a"] }]);
    await expect(sql.query("SELECT $1::int", [1])).resolves.toEqual([{ text: "SELECT $1::int" }]);
  });

  it("runs a transaction's queries in order on one connection, and gives each one's rows", async () => {
    const { calls, pool, release } = fakePool();
    const sql = createDatabase(pool as never);

    const results = await sql.transaction((tx) => [tx`UPDATE a SET x = ${1}`, tx`DELETE FROM b WHERE y = ${2}`]);

    expect(results).toEqual([[{ text: "UPDATE a SET x = $1" }], [{ text: "DELETE FROM b WHERE y = $1" }]]);
    expect(calls.map((call) => [call.on, call.text, call.values])).toEqual([
      ["client", "BEGIN", undefined],
      ["client", "UPDATE a SET x = $1", [1]],
      ["client", "DELETE FROM b WHERE y = $1", [2]],
      ["client", "COMMIT", undefined],
    ]);
    expect(release).toHaveBeenCalledWith(false);

    // Queries made with the plain tag work the same.
    await sql.transaction([sql`SELECT ${"x"}`]);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("rolls a failed transaction back and passes Postgres's error through unchanged", async () => {
    const { calls, pool, release } = fakePool({ failOn: "INSERT" });
    const sql = createDatabase(pool as never);

    await expect(sql.transaction((tx) => [tx`UPDATE a SET x = 1`, tx`INSERT INTO accounts VALUES (${1})`, tx`SELECT 2`])).rejects.toMatchObject({
      code: "23505",
      constraint: "accounts_pkey",
    });
    expect(calls.map((call) => call.text)).toEqual(["BEGIN", "UPDATE a SET x = 1", "INSERT INTO accounts VALUES ($1)", "ROLLBACK"]);
    expect(release).toHaveBeenCalledWith(false);
  });

  it("closes a connection that could not roll back instead of reusing it", async () => {
    const { pool, release } = fakePool({ failOn: "INSERT", rollbackFails: true });
    const sql = createDatabase(pool as never);

    await expect(sql.transaction([sql`INSERT INTO t VALUES (1)`])).rejects.toMatchObject({ code: "23505" });
    expect(release).toHaveBeenCalledWith(true);
  });

  it("encrypts connections to Supabase and leaves this PC's database plain", () => {
    const supabase = poolConfig(
      "postgresql://postgres.abcdefghijklmnop:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require&channel_binding=require",
    );

    expect(supabase).toMatchObject({ max: 3, ssl: { rejectUnauthorized: false } });
    // The address's own SSL settings are left out, so the pool's apply.
    expect(supabase.connectionString).toBe(
      "postgresql://postgres.abcdefghijklmnop:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
    );
    expect(poolConfig("postgresql://postgres@localhost:5433/kyron")).not.toHaveProperty("ssl");
  });
});
