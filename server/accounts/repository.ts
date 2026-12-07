import "server-only";

import { getDatabase } from "@/server/db/client";
import {
  ACCESS_IDENTITIES,
  type AccessIdentity,
} from "@/server/identity/access-codes";
import type { AccessRole, AccountStatus } from "@/types/api";

import type {
  AccountPatch,
  AccountRecord,
  NewAccount,
  SessionAccount,
} from "./types";

// Rows never carry the code hash: queries select "code_hash IS NOT NULL"
// at most. Nothing here logs codes, hashes or emails.

type SessionRow = {
  id: string;
  name: string;
  email: string | null;
  role: AccessRole;
  status: AccountStatus;
  session_version: number | string;
};

type AccountRow = SessionRow & {
  has_code: boolean;
  code_set_at: string | Date | null;
  last_sign_in_at: string | Date | null;
  created_by: string;
  record_created_at: string | Date;
  record_updated_at: string | Date;
};

const UNDEFINED_TABLE = "42P01";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const ROLE_CHECK_CONSTRAINT = "accounts_role_check";
const CODE_HASH_PATTERN = /^[0-9a-f]{64}$/;

// The accounts table is missing until `npm run db:migrate` runs.
export function isUndefinedTable(error: unknown): boolean {
  return postgresErrorCode(error) === UNDEFINED_TABLE;
}

export function isUniqueViolation(error: unknown): boolean {
  return postgresErrorCode(error) === UNIQUE_VIOLATION;
}

export function isCheckViolation(error: unknown): boolean {
  return postgresErrorCode(error) === CHECK_VIOLATION;
}

// The role rule before migration 134 allows only admin and developer, so a
// User account fails here until the migration runs.
export function isRoleCheckViolation(error: unknown): boolean {
  return (
    isCheckViolation(error) &&
    typeof error === "object" &&
    error !== null &&
    "constraint" in error &&
    error.constraint === ROLE_CHECK_CONSTRAINT
  );
}

// The account behind a session. Before the migration (no table), or if a
// built-in row is missing, the built-in accounts keep working as they did.
export async function findSessionAccount(id: string): Promise<SessionAccount | null> {
  let rows: SessionRow[];

  try {
    rows = (await getDatabase()`
      SELECT id, name, email, role, status, session_version
      FROM accounts
      WHERE id = ${id}
    `) as SessionRow[];
  } catch (error) {
    if (isUndefinedTable(error)) {
      return builtInAccount(id);
    }

    throw error;
  }

  return rows[0] ? toSessionAccount(rows[0]) : builtInAccount(id);
}

// Sign-in with an env code. Records the sign-in in the same statement that
// checks the account is active; null means the account is disabled.
export async function signInBuiltIn(identity: AccessIdentity): Promise<SessionAccount | null> {
  let rows: SessionRow[];

  try {
    rows = (await getDatabase()`
      INSERT INTO accounts (id, name, email, role, created_by, last_sign_in_at)
      VALUES (${identity.id}, ${identity.name}, ${identity.email}, ${identity.role}, 'system', NOW())
      ON CONFLICT (id) DO UPDATE
      SET last_sign_in_at = NOW(), record_updated_at = NOW()
      WHERE accounts.status = 'active'
      RETURNING id, name, email, role, status, session_version
    `) as SessionRow[];
  } catch (error) {
    if (isUndefinedTable(error)) {
      return builtInAccount(identity.id);
    }

    throw error;
  }

  return rows[0] ? toSessionAccount(rows[0]) : null;
}

// Sign-in with an account code, by its hash. One statement finds an active
// account and records the sign-in, so a disable that lands afterwards raises
// the session version and ends the new session.
export async function signInWithCodeHash(codeHash: string): Promise<SessionAccount | null> {
  assertCodeHash(codeHash);

  let rows: SessionRow[];

  try {
    rows = (await getDatabase()`
      UPDATE accounts
      SET last_sign_in_at = NOW()
      WHERE code_hash = ${codeHash} AND status = 'active'
      RETURNING id, name, email, role, status, session_version
    `) as SessionRow[];
  } catch (error) {
    if (isUndefinedTable(error)) {
      return null;
    }

    throw error;
  }

  return rows[0] ? toSessionAccount(rows[0]) : null;
}

// The functions below are for the Accounts page. They let database errors
// through (including a missing table) for the accounts service to explain.

export async function listAccounts(): Promise<AccountRecord[]> {
  const rows = (await getDatabase()`
    SELECT
      id, name, email, role, status, session_version,
      code_hash IS NOT NULL AS has_code, code_set_at, last_sign_in_at,
      created_by, record_created_at, record_updated_at
    FROM accounts
    ORDER BY
      CASE WHEN id IN ('access-admin', 'access-developer') THEN 0 ELSE 1 END,
      record_created_at,
      id
  `) as AccountRow[];

  return rows.map(toAccountRecord);
}

export async function getAccount(id: string): Promise<AccountRecord | null> {
  const rows = (await getDatabase()`
    SELECT
      id, name, email, role, status, session_version,
      code_hash IS NOT NULL AS has_code, code_set_at, last_sign_in_at,
      created_by, record_created_at, record_updated_at
    FROM accounts
    WHERE id = ${id}
  `) as AccountRow[];

  return rows[0] ? toAccountRecord(rows[0]) : null;
}

// A duplicate code hash fails with a unique violation (23505).
export async function insertAccount(account: NewAccount): Promise<AccountRecord> {
  assertCodeHash(account.codeHash);

  const rows = (await getDatabase()`
    INSERT INTO accounts (id, name, email, role, status, code_hash, code_set_at, created_by)
    VALUES (
      ${account.id}, ${account.name}, ${account.email}, ${account.role}, 'active',
      ${account.codeHash}, NOW(), ${account.createdBy}
    )
    RETURNING
      id, name, email, role, status, session_version,
      code_hash IS NOT NULL AS has_code, code_set_at, last_sign_in_at,
      created_by, record_created_at, record_updated_at
  `) as AccountRow[];

  return toAccountRecord(rows[0]);
}

// One statement. Changing the status raises the session version, which ends
// the account's sessions; a name, email or role change does not (each request
// reads them from the account). The table's CHECK rules keep the built-ins
// valid (a violation is 23514). Null when there is no such account.
export async function updateAccount(id: string, patch: AccountPatch): Promise<AccountRecord | null> {
  const emailGiven = patch.email !== undefined;
  const rows = (await getDatabase()`
    UPDATE accounts
    SET
      name = COALESCE(${patch.name ?? null}::TEXT, name),
      email = CASE WHEN ${emailGiven}::BOOLEAN THEN ${patch.email ?? null}::TEXT ELSE email END,
      role = COALESCE(${patch.role ?? null}::TEXT, role),
      status = COALESCE(${patch.status ?? null}::TEXT, status),
      session_version = session_version
        + CASE WHEN COALESCE(${patch.status ?? null}::TEXT, status) <> status THEN 1 ELSE 0 END,
      record_updated_at = NOW()
    WHERE id = ${id}
    RETURNING
      id, name, email, role, status, session_version,
      code_hash IS NOT NULL AS has_code, code_set_at, last_sign_in_at,
      created_by, record_created_at, record_updated_at
  `) as AccountRow[];

  return rows[0] ? toAccountRecord(rows[0]) : null;
}

// Sets a new code and raises the session version, so the old code stops
// working and its sessions end. The built-ins keep their env codes, so they
// never match. Null when there is no such account (or it is built-in).
export async function replaceAccountCode(id: string, codeHash: string): Promise<AccountRecord | null> {
  assertCodeHash(codeHash);

  const rows = (await getDatabase()`
    UPDATE accounts
    SET
      code_hash = ${codeHash},
      code_set_at = NOW(),
      session_version = session_version + 1,
      record_updated_at = NOW()
    WHERE id = ${id} AND id NOT IN ('access-admin', 'access-developer')
    RETURNING
      id, name, email, role, status, session_version,
      code_hash IS NOT NULL AS has_code, code_set_at, last_sign_in_at,
      created_by, record_created_at, record_updated_at
  `) as AccountRow[];

  return rows[0] ? toAccountRecord(rows[0]) : null;
}

// A built-in account (CPE Admin, CPE Test) as its env identity defines it:
// what the env code signs in as before the accounts table exists, and while
// the database cannot be reached.
export function builtInAccount(id: string): SessionAccount | null {
  const identity = Object.values(ACCESS_IDENTITIES).find((item) => item.id === id);

  return identity
    ? {
        id: identity.id,
        name: identity.name,
        email: identity.email,
        role: identity.role,
        status: "active",
        sessionVersion: 1,
      }
    : null;
}

function toSessionAccount(row: SessionRow): SessionAccount {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    sessionVersion: Number(row.session_version),
  };
}

function toAccountRecord(row: AccountRow): AccountRecord {
  return {
    ...toSessionAccount(row),
    hasCode: row.has_code === true,
    codeSetAt: toIsoString(row.code_set_at),
    lastSignInAt: toIsoString(row.last_sign_in_at),
    createdBy: row.created_by,
    createdAt: new Date(row.record_created_at).toISOString(),
    updatedAt: new Date(row.record_updated_at).toISOString(),
  };
}

function toIsoString(value: string | Date | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

// Guards against passing a code where its hash belongs.
function assertCodeHash(codeHash: string): void {
  if (!CODE_HASH_PATTERN.test(codeHash)) {
    throw new Error("Expected an account code hash.");
  }
}

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}
