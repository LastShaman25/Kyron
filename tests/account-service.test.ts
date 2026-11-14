import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// An in-memory accounts table standing in for the repository. The error
// helpers stay real, so Postgres error codes are mapped as in production.
const repo = vi.hoisted(() => {
  type Row = {
    id: string;
    name: string;
    email: string | null;
    role: "admin" | "developer" | "user";
    status: "active" | "disabled";
    sessionVersion: number;
    codeHash: string | null;
    codeSetAt: string | null;
    lastSignInAt: string | null;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
  };

  const rows = new Map<string, Row>();
  // Thrown, in order, by the next writes.
  const writeFailures: unknown[] = [];
  // Every hash written, to check none reaches a log.
  const hashesWritten: string[] = [];
  const NOW = "2026-11-14T12:00:00.000Z";

  function record(row: Row) {
    const { codeHash, ...rest } = row;

    return { ...rest, hasCode: codeHash !== null };
  }

  function nextFailure() {
    const failure = writeFailures.shift();

    if (failure) {
      throw failure;
    }
  }

  function assertUniqueHash(codeHash: string, id: string) {
    if ([...rows.values()].some((row) => row.codeHash === codeHash && row.id !== id)) {
      throw Object.assign(new Error("duplicate key value"), { code: "23505" });
    }
  }

  return {
    rows,
    writeFailures,
    hashesWritten,
    seed(row: Partial<Row> & Pick<Row, "id" | "name" | "role">) {
      rows.set(row.id, {
        email: null,
        status: "active",
        sessionVersion: 1,
        codeHash: null,
        codeSetAt: null,
        lastSignInAt: null,
        createdBy: "system",
        createdAt: NOW,
        updatedAt: NOW,
        ...row,
      });
    },
    listAccounts: vi.fn(async () => [...rows.values()].map(record)),
    getAccount: vi.fn(async (id: string) => {
      const row = rows.get(id);

      return row ? record(row) : null;
    }),
    insertAccount: vi.fn(
      async (account: {
        id: string;
        name: string;
        email: string | null;
        role: "admin" | "developer" | "user";
        codeHash: string;
        createdBy: string;
      }) => {
        nextFailure();
        assertUniqueHash(account.codeHash, account.id);
        hashesWritten.push(account.codeHash);

        const row: Row = {
          id: account.id,
          name: account.name,
          email: account.email,
          role: account.role,
          status: "active",
          sessionVersion: 1,
          codeHash: account.codeHash,
          codeSetAt: NOW,
          lastSignInAt: null,
          createdBy: account.createdBy,
          createdAt: NOW,
          updatedAt: NOW,
        };

        rows.set(row.id, row);

        return record(row);
      },
    ),
    updateAccount: vi.fn(
      async (
        id: string,
        patch: { name?: string; email?: string | null; role?: Row["role"]; status?: Row["status"] },
      ) => {
        nextFailure();

        const row = rows.get(id);

        if (!row) {
          return null;
        }

        const status = patch.status ?? row.status;
        const updated: Row = {
          ...row,
          name: patch.name ?? row.name,
          email: patch.email !== undefined ? patch.email : row.email,
          role: patch.role ?? row.role,
          status,
          sessionVersion: row.sessionVersion + (status !== row.status ? 1 : 0),
        };

        rows.set(id, updated);

        return record(updated);
      },
    ),
    replaceAccountCode: vi.fn(async (id: string, codeHash: string) => {
      nextFailure();

      const row = rows.get(id);

      if (!row || id === "access-admin" || id === "access-developer") {
        return null;
      }

      assertUniqueHash(codeHash, id);
      hashesWritten.push(codeHash);

      const updated: Row = { ...row, codeHash, codeSetAt: NOW, sessionVersion: row.sessionVersion + 1 };

      rows.set(id, updated);

      return record(updated);
    }),
  };
});
const logs = vi.hoisted(() => ({ logEvent: vi.fn(async () => undefined) }));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => logs);
vi.mock("@/server/accounts/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/accounts/repository")>();

  return {
    isCheckViolation: actual.isCheckViolation,
    isRoleCheckViolation: actual.isRoleCheckViolation,
    isUndefinedTable: actual.isUndefinedTable,
    isUniqueViolation: actual.isUniqueViolation,
    listAccounts: repo.listAccounts,
    getAccount: repo.getAccount,
    insertAccount: repo.insertAccount,
    updateAccount: repo.updateAccount,
    replaceAccountCode: repo.replaceAccountCode,
  };
});

import { ACCOUNT_CODE_ALPHABET, hashAccountCode, normalizeAccountCode } from "@/server/accounts/codes";
import {
  AccountCodeError,
  AccountNotFoundError,
  AccountRuleError,
  AccountsNotReadyError,
  createAccount,
  USER_ROLE_NOT_READY_MESSAGE,
  issueNewAccountCode,
  listAccountItems,
  updateAccount,
} from "@/server/accounts/service";
import type { CurrentUser } from "@/server/identity/current-user";

const ENV_NAMES = [
  "ACCESS_CODE_ADMIN",
  "ACCESS_CODE_DEVELOPER",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "APP_BASE_URL",
  "VERCEL",
] as const;
const savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
const adminCode = "Admin-Env-Code-123";
const developerCode = "Dev-Env-Code-456";
const danaId = "0f6f2d4e-58b5-4c43-9d55-3f1b0c3ad1f2";
const adaId = "6a1c3f0e-2b4d-4e8f-9a7b-1c2d3e4f5a6b";
const danaEmail = "dana@example.com";
const codePattern = new RegExp(`^[${ACCOUNT_CODE_ALPHABET}]{4}-[${ACCOUNT_CODE_ALPHABET}]{4}-[${ACCOUNT_CODE_ALPHABET}]{4}$`);
const builtInAdmin: CurrentUser = { id: "access-admin", name: "CPE Admin", email: "admin@cpe.localhost", role: "admin" };
const ada: CurrentUser = { id: adaId, name: "Ada Admin", email: "", role: "admin" };
const uniqueViolation = () => Object.assign(new Error("duplicate key value"), { code: "23505" });
const missingTable = Object.assign(new Error('relation "accounts" does not exist'), { code: "42P01" });
const checkViolation = Object.assign(new Error("violates check constraint"), { code: "23514" });
// What Postgres reports for a User account before migration 134.
const roleCheckViolation = Object.assign(new Error('violates check constraint "accounts_role_check"'), {
  code: "23514",
  constraint: "accounts_role_check",
});

let issuedCodes: string[] = [];

beforeEach(() => {
  process.env.ACCESS_CODE_ADMIN = adminCode;
  process.env.ACCESS_CODE_DEVELOPER = developerCode;
  process.env.VERCEL_PROJECT_PRODUCTION_URL = "kyron-neon.vercel.app";
  delete process.env.APP_BASE_URL;
  delete process.env.VERCEL;

  repo.rows.clear();
  repo.writeFailures.length = 0;
  repo.hashesWritten.length = 0;
  issuedCodes = [];
  repo.seed({ id: "access-admin", name: "CPE Admin", role: "admin", email: "admin@cpe.localhost" });
  repo.seed({ id: "access-developer", name: "CPE Test", role: "developer", email: "developer@cpe.localhost" });
  repo.seed({ id: adaId, name: "Ada Admin", role: "admin", codeHash: "1".repeat(64), sessionVersion: 3 });
  repo.seed({ id: danaId, name: "Dana Reviewer", role: "developer", email: danaEmail, codeHash: "2".repeat(64), sessionVersion: 2 });
});

afterEach(() => {
  // Account events never carry a code, a hash or an email.
  const logged = JSON.stringify(logs.logEvent.mock.calls);

  for (const secret of [...issuedCodes, ...issuedCodes.map(normalizeAccountCode), ...repo.hashesWritten, danaEmail, "dana@new.example"]) {
    expect(logged).not.toContain(secret);
  }
});

afterAll(() => {
  for (const name of ENV_NAMES) {
    if (savedEnv[name] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = savedEnv[name];
    }
  }
});

function remember<T extends { code: string }>(result: T): T {
  issuedCodes.push(result.code);

  return result;
}

describe("listing accounts", () => {
  it("marks built-ins, the caller and how each account signs in", async () => {
    repo.seed({ id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", name: "No Code Yet", role: "developer" });

    const result = await listAccountItems(ada);
    const byId = Object.fromEntries(result.accounts.map((account) => [account.id, account]));

    expect(result.invitationSiteUrl).toBe("https://kyron-neon.vercel.app");
    expect(byId["access-admin"]).toMatchObject({ builtIn: true, isSelf: false, signInMethod: "env_admin" });
    expect(byId["access-developer"]).toMatchObject({ builtIn: true, signInMethod: "env_developer" });
    expect(byId[adaId]).toMatchObject({ builtIn: false, isSelf: true, signInMethod: "account" });
    expect(byId["9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a"]).toMatchObject({ signInMethod: "none" });
    expect(JSON.stringify(result)).not.toMatch(/hash/i);
  });

  it("says CPE Test can't sign in when ACCESS_CODE_DEVELOPER is unset", async () => {
    delete process.env.ACCESS_CODE_DEVELOPER;

    const result = await listAccountItems(ada);

    expect(result.accounts.find((account) => account.id === "access-developer")?.signInMethod).toBe("none");
  });

  it("asks for the migration when the table is missing", async () => {
    repo.listAccounts.mockRejectedValueOnce(missingTable);

    await expect(listAccountItems(ada)).rejects.toBeInstanceOf(AccountsNotReadyError);
  });
});

describe("creating an account", () => {
  it("generates a code, stores only its hash and returns it once", async () => {
    const result = remember(
      await createAccount({ name: "Sam Writer", email: "sam@example.com", role: "developer", code: null }, ada),
    );

    expect(result.code).toMatch(codePattern);
    expect(result.signInUrl).toBe("https://kyron-neon.vercel.app/sign-in");
    expect(result.account).toMatchObject({
      name: "Sam Writer",
      email: "sam@example.com",
      role: "developer",
      status: "active",
      builtIn: false,
      isSelf: false,
      signInMethod: "account",
    });
    expect(repo.insertAccount).toHaveBeenCalledWith(
      expect.objectContaining({ codeHash: hashAccountCode(normalizeAccountCode(result.code)), createdBy: adaId }),
    );
    expect(JSON.stringify(repo.insertAccount.mock.calls)).not.toContain(result.code);
    expect(logs.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "auth",
        event: "auth.account.created",
        actorId: adaId,
        data: { accountId: result.account.id, role: "developer", changed: ["name", "email", "role", "code"] },
      }),
    );
  });

  it("uses a typed code, ignoring case, spaces and dashes", async () => {
    const result = remember(
      await createAccount({ name: "Sam Writer", email: null, role: "admin", code: "team-sam 2026" }, ada),
    );

    expect(result.code).toBe("team-sam 2026");
    expect(repo.insertAccount).toHaveBeenCalledWith(expect.objectContaining({ codeHash: hashAccountCode("TEAMSAM2026") }));
  });

  it("refuses a typed code that is too short or is an env code", async () => {
    await expect(createAccount({ name: "Sam", email: null, role: "developer", code: "abc" }, ada)).rejects.toBeInstanceOf(
      AccountCodeError,
    );
    await expect(
      createAccount({ name: "Sam", email: null, role: "developer", code: "admin env code 123" }, ada),
    ).rejects.toThrow("That code is kept for a built-in account. Choose another.");
    expect(repo.insertAccount).not.toHaveBeenCalled();
  });

  it("says a typed code is already in use", async () => {
    repo.seed({ id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", name: "Other", role: "developer", codeHash: hashAccountCode("TAKENCODE1") });

    const attempt = createAccount({ name: "Sam", email: null, role: "developer", code: "taken-code-1" }, ada);

    await expect(attempt).rejects.toBeInstanceOf(AccountRuleError);
    await expect(attempt).rejects.toThrow("That code is already in use; choose another.");
  });

  it("tries a fresh generated code when one is already in use", async () => {
    repo.writeFailures.push(uniqueViolation(), uniqueViolation());

    const result = remember(await createAccount({ name: "Sam", email: null, role: "developer", code: null }, ada));

    expect(repo.insertAccount).toHaveBeenCalledTimes(3);
    expect(result.code).toMatch(codePattern);
  });

  it("gives up after three generated codes are in use", async () => {
    repo.writeFailures.push(uniqueViolation(), uniqueViolation(), uniqueViolation());

    await expect(createAccount({ name: "Sam", email: null, role: "developer", code: null }, ada)).rejects.toMatchObject({
      code: "23505",
    });
    expect(repo.insertAccount).toHaveBeenCalledTimes(3);
    expect(logs.logEvent).not.toHaveBeenCalled();
  });

  it("maps the table's own rules and a missing table", async () => {
    repo.writeFailures.push(checkViolation);

    await expect(createAccount({ name: "Sam", email: null, role: "developer", code: null }, ada)).rejects.toBeInstanceOf(
      AccountRuleError,
    );

    repo.writeFailures.push(missingTable);

    await expect(createAccount({ name: "Sam", email: null, role: "developer", code: null }, ada)).rejects.toBeInstanceOf(
      AccountsNotReadyError,
    );
  });

  it("creates a User account and logs it as a user", async () => {
    const result = remember(await createAccount({ name: "Uma User", email: null, role: "user", code: null }, ada));

    expect(result.account).toMatchObject({ name: "Uma User", role: "user", status: "active", signInMethod: "account" });
    expect(logs.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "auth.account.created",
        message: 'Ada Admin created the account "Uma User" as a user.',
        data: expect.objectContaining({ role: "user" }),
      }),
    );
  });

  it("asks for the migration when the table doesn't allow the User role yet", async () => {
    repo.writeFailures.push(roleCheckViolation);

    const attempt = createAccount({ name: "Uma User", email: null, role: "user", code: null }, ada);

    await expect(attempt).rejects.toBeInstanceOf(AccountsNotReadyError);
    await expect(attempt).rejects.toThrow(USER_ROLE_NOT_READY_MESSAGE);
  });
});

describe("updating an account", () => {
  it("renames and re-roles another account without ending its sessions", async () => {
    const { account } = await updateAccount(
      danaId,
      { name: "Dana R.", email: "dana@new.example", role: "admin" },
      ada,
    );

    expect(account).toMatchObject({ name: "Dana R.", email: "dana@new.example", role: "admin", status: "active" });
    expect(repo.rows.get(danaId)?.sessionVersion).toBe(2);
    expect(logs.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "auth.account.updated",
        data: { accountId: danaId, role: "admin", changed: ["name", "email", "role"] },
      }),
    );
  });

  it("disables an account, raising its session version, and enables it again", async () => {
    const disabled = await updateAccount(danaId, { status: "disabled" }, ada);

    expect(disabled.account.status).toBe("disabled");
    expect(repo.rows.get(danaId)?.sessionVersion).toBe(3);
    expect(logs.logEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: "auth.account.disabled", level: "warn" }),
    );

    const enabled = await updateAccount(danaId, { status: "active" }, ada);

    expect(enabled.account.status).toBe("active");
    expect(repo.rows.get(danaId)?.sessionVersion).toBe(4);
    expect(logs.logEvent).toHaveBeenLastCalledWith(expect.objectContaining({ event: "auth.account.enabled" }));
  });

  it("moves an account to the User role and back", async () => {
    await expect(updateAccount(danaId, { role: "user" }, ada)).resolves.toMatchObject({ account: { role: "user" } });
    expect(repo.rows.get(danaId)?.role).toBe("user");
    // A role change takes effect on the next request; sessions don't end.
    expect(repo.rows.get(danaId)?.sessionVersion).toBe(2);

    await expect(updateAccount(danaId, { role: "developer" }, ada)).resolves.toMatchObject({
      account: { role: "developer" },
    });

    repo.writeFailures.push(roleCheckViolation);
    await expect(updateAccount(danaId, { role: "user" }, ada)).rejects.toThrow(USER_ROLE_NOT_READY_MESSAGE);
  });

  it("writes and logs nothing when nothing changes", async () => {
    const { account } = await updateAccount(danaId, { name: "Dana Reviewer", role: "developer" }, ada);

    expect(account.name).toBe("Dana Reviewer");
    expect(repo.updateAccount).not.toHaveBeenCalled();
    expect(logs.logEvent).not.toHaveBeenCalled();
  });

  it("won't change your own role or disable you", async () => {
    await expect(updateAccount(adaId, { role: "developer" }, ada)).rejects.toThrow("You can't change your own role.");
    await expect(updateAccount(adaId, { status: "disabled" }, ada)).rejects.toThrow(
      "You can't disable your own account.",
    );
    // Your own name and email are fine; so is resending your current role.
    await expect(updateAccount(adaId, { name: "Ada L.", role: "admin" }, ada)).resolves.toMatchObject({
      account: { name: "Ada L.", isSelf: true },
    });
  });

  it("keeps CPE Admin an active admin", async () => {
    await expect(updateAccount("access-admin", { role: "developer" }, ada)).rejects.toThrow(
      "The built-in admin account is always an admin.",
    );
    await expect(updateAccount("access-admin", { status: "disabled" }, ada)).rejects.toBeInstanceOf(AccountRuleError);
    await expect(updateAccount("access-admin", { name: "Studio Admin" }, ada)).resolves.toMatchObject({
      account: { name: "Studio Admin", builtIn: true },
    });
  });

  it("keeps CPE Test a developer, but lets it be renamed and disabled", async () => {
    await expect(updateAccount("access-developer", { role: "admin" }, ada)).rejects.toThrow(
      "The built-in developer account is always a developer.",
    );
    await expect(updateAccount("access-developer", { role: "user" }, ada)).rejects.toThrow(
      "The built-in developer account is always a developer.",
    );
    await expect(updateAccount("access-developer", { name: "Shared login", status: "disabled" }, builtInAdmin)).resolves.toMatchObject({
      account: { name: "Shared login", status: "disabled" },
    });
    expect(logs.logEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: "auth.account.disabled", data: expect.objectContaining({ changed: ["name", "status"] }) }),
    );
  });

  it("reports a missing account, a broken table rule and a missing table", async () => {
    await expect(updateAccount("9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", { name: "X" }, ada)).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );

    repo.writeFailures.push(checkViolation);
    await expect(updateAccount(danaId, { name: "X" }, ada)).rejects.toBeInstanceOf(AccountRuleError);

    repo.getAccount.mockRejectedValueOnce(missingTable);
    await expect(updateAccount(danaId, { name: "X" }, ada)).rejects.toBeInstanceOf(AccountsNotReadyError);
  });
});

describe("issuing a new code", () => {
  it("replaces the code and raises the session version", async () => {
    const { response, sessionVersion } = await issueNewAccountCode(danaId, { code: null }, ada);

    remember(response);
    expect(response.code).toMatch(codePattern);
    expect(response.account).toMatchObject({ id: danaId, isSelf: false, signInMethod: "account" });
    expect(sessionVersion).toBe(3);
    expect(repo.rows.get(danaId)?.codeHash).toBe(hashAccountCode(normalizeAccountCode(response.code)));
    expect(logs.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "auth.account.code_replaced",
        data: { accountId: danaId, role: "developer", changed: ["code"] },
      }),
    );
  });

  it("returns the caller's new version when they give themselves a code", async () => {
    const { response, sessionVersion } = await issueNewAccountCode(adaId, { code: "ada new code 9" }, ada);

    remember(response);
    expect(response.account.isSelf).toBe(true);
    expect(response.code).toBe("ada new code 9");
    expect(sessionVersion).toBe(4);
  });

  it("retries a generated code that is in use", async () => {
    repo.writeFailures.push(uniqueViolation());

    remember((await issueNewAccountCode(danaId, { code: null }, ada)).response);
    expect(repo.replaceAccountCode).toHaveBeenCalledTimes(2);
  });

  it("refuses the built-ins, whose codes live in the env file", async () => {
    await expect(issueNewAccountCode("access-admin", { code: null }, ada)).rejects.toBeInstanceOf(AccountRuleError);
    await expect(issueNewAccountCode("access-developer", { code: null }, ada)).rejects.toBeInstanceOf(AccountRuleError);
    expect(repo.replaceAccountCode).not.toHaveBeenCalled();
  });

  it("refuses an env code and reports a missing account", async () => {
    await expect(issueNewAccountCode(danaId, { code: developerCode.toLowerCase() }, ada)).rejects.toBeInstanceOf(
      AccountCodeError,
    );
    await expect(
      issueNewAccountCode("9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", { code: null }, ada),
    ).rejects.toBeInstanceOf(AccountNotFoundError);
    expect(repo.replaceAccountCode).not.toHaveBeenCalled();
  });
});
