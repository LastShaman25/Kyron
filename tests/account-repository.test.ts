import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({
  getDatabase: vi.fn(),
}));

import {
  findSessionAccount,
  getAccount,
  insertAccount,
  isUndefinedTable,
  listAccounts,
  replaceAccountCode,
  signInBuiltIn,
  signInWithCodeHash,
  updateAccount,
} from "@/server/accounts/repository";
import { getDatabase } from "@/server/db/client";
import { ACCESS_IDENTITIES } from "@/server/identity/access-codes";

const hash = "a".repeat(64);
const accountId = "0f6f2d4e-58b5-4c43-9d55-3f1b0c3ad1f2";
const row = {
  id: accountId,
  name: "Dana Reviewer",
  email: "dana@example.com",
  role: "developer",
  status: "active",
  session_version: 2,
  has_code: true,
  code_set_at: new Date("2026-11-14T10:00:00Z"),
  last_sign_in_at: null,
  created_by: "access-admin",
  record_created_at: "2026-11-14T09:00:00Z",
  record_updated_at: "2026-11-14T10:00:00Z",
};
const missingTable = Object.assign(new Error('relation "accounts" does not exist'), { code: "42P01" });

describe("accounts repository", () => {
  let query = "";
  let values: unknown[] = [];
  let result: () => unknown[] = () => [];

  beforeEach(() => {
    query = "";
    values = [];
    result = () => [];

    const sql = (strings: TemplateStringsArray, ...parameters: unknown[]) => {
      query = strings.join("?").replace(/\s+/g, " ");
      values = parameters;

      try {
        return Promise.resolve(result());
      } catch (error) {
        return Promise.reject(error);
      }
    };

    vi.mocked(getDatabase).mockReturnValue(sql as unknown as ReturnType<typeof getDatabase>);
  });

  it("never selects the code hash for the Accounts page", async () => {
    result = () => [row];

    const accounts = await listAccounts();

    expect(query).toContain("code_hash IS NOT NULL AS has_code");
    expect(query.replace("code_hash IS NOT NULL", "")).not.toContain("code_hash");
    expect(accounts).toEqual([
      {
        id: accountId,
        name: "Dana Reviewer",
        email: "dana@example.com",
        role: "developer",
        status: "active",
        sessionVersion: 2,
        hasCode: true,
        codeSetAt: "2026-11-14T10:00:00.000Z",
        lastSignInAt: null,
        createdBy: "access-admin",
        createdAt: "2026-11-14T09:00:00.000Z",
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(accounts)).not.toMatch(/hash/i);

    await getAccount(accountId);
    expect(query.replace("code_hash IS NOT NULL", "")).not.toContain("code_hash");
    expect(values).toEqual([accountId]);
  });

  it("signs in with a code hash in one statement that requires an active account", async () => {
    result = () => [row];

    await expect(signInWithCodeHash(hash)).resolves.toMatchObject({ id: accountId, sessionVersion: 2 });
    expect(query).toContain("UPDATE accounts SET last_sign_in_at = NOW()");
    expect(query).toContain("WHERE code_hash = ? AND status = 'active'");
    expect(values).toEqual([hash]);

    result = () => [];
    await expect(signInWithCodeHash(hash)).resolves.toBeNull();
  });

  it("refuses to look up anything that is not a code hash", async () => {
    await expect(signInWithCodeHash("ABCD-EFGH-JKMN")).rejects.toThrow("Expected an account code hash.");
    await expect(replaceAccountCode(accountId, "ABCDEFGHJKMN")).rejects.toThrow();
    expect(query).toBe("");
  });

  it("signs in a built-in account only while it is active", async () => {
    result = () => [{ ...ACCESS_IDENTITIES.developer, status: "active", session_version: 1 }];

    await expect(signInBuiltIn(ACCESS_IDENTITIES.developer)).resolves.toMatchObject({
      id: "access-developer",
      name: "CPE Test",
      sessionVersion: 1,
    });
    expect(query).toContain("ON CONFLICT (id) DO UPDATE");
    expect(query).toContain("WHERE accounts.status = 'active'");

    // No row back: CPE Test is disabled.
    result = () => [];
    await expect(signInBuiltIn(ACCESS_IDENTITIES.developer)).resolves.toBeNull();
  });

  it("keeps the built-in accounts working before the migration", async () => {
    result = () => {
      throw missingTable;
    };

    expect(isUndefinedTable(missingTable)).toBe(true);
    await expect(signInBuiltIn(ACCESS_IDENTITIES.admin)).resolves.toEqual({
      id: "access-admin",
      name: "CPE Admin",
      email: "admin@cpe.localhost",
      role: "admin",
      status: "active",
      sessionVersion: 1,
    });
    await expect(findSessionAccount("access-developer")).resolves.toMatchObject({
      id: "access-developer",
      status: "active",
      sessionVersion: 1,
    });
    await expect(findSessionAccount(accountId)).resolves.toBeNull();
    await expect(signInWithCodeHash(hash)).resolves.toBeNull();
    await expect(listAccounts()).rejects.toBe(missingTable);
  });

  it("falls back to a built-in account whose row is missing, but not to other accounts", async () => {
    result = () => [];

    await expect(findSessionAccount("access-admin")).resolves.toMatchObject({ role: "admin", status: "active" });
    await expect(findSessionAccount(accountId)).resolves.toBeNull();
  });

  it("lets other database errors through", async () => {
    const outage = Object.assign(new Error("fetch failed"), { code: "ECONNRESET" });

    result = () => {
      throw outage;
    };

    await expect(findSessionAccount("access-admin")).rejects.toBe(outage);
    await expect(signInBuiltIn(ACCESS_IDENTITIES.admin)).rejects.toBe(outage);
    await expect(signInWithCodeHash(hash)).rejects.toBe(outage);
  });

  it("raises the session version only when the status changes", async () => {
    result = () => [{ ...row, status: "disabled", session_version: 3 }];

    await expect(updateAccount(accountId, { status: "disabled" })).resolves.toMatchObject({
      status: "disabled",
      sessionVersion: 3,
    });
    expect(query).toContain("session_version = session_version + CASE WHEN COALESCE(?::TEXT, status) <> status THEN 1 ELSE 0 END");
    expect(values).toEqual([null, false, null, null, "disabled", "disabled", accountId]);

    await updateAccount(accountId, { name: "Dana R.", email: null });
    expect(values).toEqual(["Dana R.", true, null, null, null, null, accountId]);

    result = () => [];
    await expect(updateAccount(accountId, { role: "admin" })).resolves.toBeNull();
  });

  it("replaces a code on a non-built-in account and ends its sessions", async () => {
    result = () => [{ ...row, session_version: 3 }];

    await expect(replaceAccountCode(accountId, hash)).resolves.toMatchObject({ sessionVersion: 3 });
    expect(query).toContain("session_version = session_version + 1");
    expect(query).toContain("code_set_at = NOW()");
    expect(query).toContain("id NOT IN ('access-admin', 'access-developer')");
    expect(values).toEqual([hash, accountId]);
  });

  it("stores only the hash of a new account's code", async () => {
    result = () => [row];

    await insertAccount({
      id: accountId,
      name: "Dana Reviewer",
      email: "dana@example.com",
      role: "developer",
      codeHash: hash,
      createdBy: "access-admin",
    });

    expect(query).toContain("INSERT INTO accounts");
    expect(values).toEqual([accountId, "Dana Reviewer", "dana@example.com", "developer", hash, "access-admin"]);
  });
});
