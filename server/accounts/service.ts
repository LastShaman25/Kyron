import "server-only";

import { randomUUID } from "node:crypto";

import { getAccessCodes, getInvitationSiteUrl } from "@/server/env";
import { ACCESS_IDENTITIES } from "@/server/identity/access-codes";
import type { CurrentUser } from "@/server/identity/current-user";
import { logEvent } from "@/server/logging/writer";
import type {
  AccessRole,
  AccountCodeResponse,
  AccountItem,
  AccountListResponse,
  AccountResponse,
  AccountSignInMethod,
} from "@/types/api";

import {
  checkTypedAccountCode,
  generateAccountCode,
  hashAccountCode,
  normalizeAccountCode,
} from "./codes";
import {
  getAccount,
  insertAccount,
  isCheckViolation,
  isRoleCheckViolation,
  isUndefinedTable,
  isUniqueViolation,
  listAccounts,
  replaceAccountCode,
  updateAccount as updateAccountRow,
} from "./repository";
import { isBuiltInAccountId, type AccountPatch, type AccountRecord } from "./types";

// The rules of the Accounts page. Codes are returned once, to the admin who
// made them, and only their hashes are stored. Nothing here logs a code, a
// hash or an email.

export type NewAccountInput = {
  name: string;
  email: string | null;
  role: AccessRole;
  // A code the admin typed, or null to generate one.
  code: string | null;
};

export type NewCodeInput = {
  code: string | null;
};

// The new code's response, plus the account's new session version so the
// route can re-issue the caller's own cookie.
export type IssuedAccountCode = {
  response: AccountCodeResponse;
  sessionVersion: number;
};

export class AccountNotFoundError extends Error {
  constructor() {
    super("That account was not found.");
    this.name = "AccountNotFoundError";
  }
}

// A change the account rules don't allow (409).
export class AccountRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountRuleError";
  }
}

// A typed code that is too short, has other characters, or is an env code (400).
export class AccountCodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountCodeError";
  }
}

// The accounts table is missing until migrations 131-133 run, or the User
// role until migration 134 runs (503).
export class AccountsNotReadyError extends Error {
  constructor(message = "Accounts aren't set up yet. Run npm run db:migrate first.") {
    super(message);
    this.name = "AccountsNotReadyError";
  }
}

export const USER_ROLE_NOT_READY_MESSAGE =
  "The User role needs the latest migration. Run npm run db:migrate first.";

const BUILT_IN_ADMIN_ID = ACCESS_IDENTITIES.admin.id;
const BUILT_IN_DEVELOPER_ID = ACCESS_IDENTITIES.developer.id;
const GENERATED_CODE_ATTEMPTS = 3;
const CODE_IN_USE_MESSAGE = "That code is already in use; choose another.";

export async function listAccountItems(actor: CurrentUser): Promise<AccountListResponse> {
  const records = await withAccountsTable(() => listAccounts());

  return {
    accounts: records.map((record) => toAccountItem(record, actor)),
    invitationSiteUrl: getInvitationSiteUrl(),
  };
}

export async function createAccount(
  input: NewAccountInput,
  actor: CurrentUser,
): Promise<AccountCodeResponse> {
  const { code, record } = await withAccountsTable(() =>
    saveWithCode(input.code, (codeHash) =>
      insertAccount({
        id: randomUUID(),
        name: input.name,
        email: input.email,
        role: input.role,
        codeHash,
        createdBy: actor.id,
      }),
    ),
  );

  await logEvent({
    category: "auth",
    event: "auth.account.created",
    message: `${actor.name} created the account "${record.name}" as ${roleWithArticle(record.role)}.`,
    actorId: actor.id,
    actorRole: actor.role,
    data: {
      accountId: record.id,
      role: record.role,
      changed: input.email ? ["name", "email", "role", "code"] : ["name", "role", "code"],
    },
  });

  return codeResponse(record, code, actor);
}

// Name, email, role and status. Changing the status raises the account's
// session version, which ends its sessions.
export async function updateAccount(
  id: string,
  changes: AccountPatch,
  actor: CurrentUser,
): Promise<AccountResponse> {
  const result = await withAccountsTable(async () => {
    const current = await getAccount(id);

    if (!current) {
      throw new AccountNotFoundError();
    }

    const patch = changedFields(current, changes);

    checkAccountChange(current, patch, actor);

    if (Object.keys(patch).length === 0) {
      return { record: current, patch };
    }

    const record = await updateAccountRow(id, patch);

    if (!record) {
      throw new AccountNotFoundError();
    }

    return { record, patch };
  });
  const { record, patch } = result;
  const changed = Object.keys(patch);

  if (changed.length > 0) {
    await logAccountUpdate(record, patch, changed, actor);
  }

  return { account: toAccountItem(record, actor) };
}

// A new code replaces the old one, which stops working, and ends the
// account's sessions. The built-ins keep their env codes.
export async function issueNewAccountCode(
  id: string,
  input: NewCodeInput,
  actor: CurrentUser,
): Promise<IssuedAccountCode> {
  const { code, record } = await withAccountsTable(async () => {
    const current = await getAccount(id);

    if (!current) {
      throw new AccountNotFoundError();
    }

    if (isBuiltInAccountId(current.id)) {
      throw new AccountRuleError(
        "Built-in accounts sign in with the codes in the env file, so they can't get a new code here.",
      );
    }

    return saveWithCode(input.code, async (codeHash) => {
      const updated = await replaceAccountCode(id, codeHash);

      if (!updated) {
        throw new AccountNotFoundError();
      }

      return updated;
    });
  });

  await logEvent({
    category: "auth",
    event: "auth.account.code_replaced",
    message: `${actor.name} gave "${record.name}" a new code. The old code no longer works and its sessions have ended.`,
    actorId: actor.id,
    actorRole: actor.role,
    data: { accountId: record.id, role: record.role, changed: ["code"] },
  });

  return {
    response: codeResponse(record, code, actor),
    sessionVersion: record.sessionVersion,
  };
}

// Saves an account with a typed code, or with a generated one. A generated
// code that happens to match another account's is replaced and tried again.
async function saveWithCode(
  typedCode: string | null,
  save: (codeHash: string) => Promise<AccountRecord>,
): Promise<{ code: string; record: AccountRecord }> {
  if (typedCode !== null) {
    const checked = checkTypedAccountCode(typedCode, getAccessCodes());

    if (!checked.ok) {
      throw new AccountCodeError(checked.message);
    }

    try {
      return { code: typedCode, record: await save(hashAccountCode(checked.code)) };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AccountRuleError(CODE_IN_USE_MESSAGE);
      }

      throw error;
    }
  }

  for (let attempt = 1; ; attempt += 1) {
    const code = generateAccountCode();

    try {
      return { code, record: await save(hashAccountCode(normalizeAccountCode(code))) };
    } catch (error) {
      if (!isUniqueViolation(error) || attempt >= GENERATED_CODE_ATTEMPTS) {
        throw error;
      }
    }
  }
}

// The fields that would actually change.
function changedFields(current: AccountRecord, changes: AccountPatch): AccountPatch {
  const patch: AccountPatch = {};

  if (changes.name !== undefined && changes.name !== current.name) {
    patch.name = changes.name;
  }

  if (changes.email !== undefined && changes.email !== current.email) {
    patch.email = changes.email;
  }

  if (changes.role !== undefined && changes.role !== current.role) {
    patch.role = changes.role;
  }

  if (changes.status !== undefined && changes.status !== current.status) {
    patch.status = changes.status;
  }

  return patch;
}

// The database enforces the built-in rules too; these give a clear message.
function checkAccountChange(account: AccountRecord, patch: AccountPatch, actor: CurrentUser): void {
  if (account.id === actor.id && patch.role !== undefined) {
    throw new AccountRuleError("You can't change your own role.");
  }

  if (account.id === actor.id && patch.status !== undefined) {
    throw new AccountRuleError("You can't disable your own account.");
  }

  if (account.id === BUILT_IN_ADMIN_ID && patch.role !== undefined) {
    throw new AccountRuleError("The built-in admin account is always an admin.");
  }

  if (account.id === BUILT_IN_ADMIN_ID && patch.status === "disabled") {
    throw new AccountRuleError(
      "The built-in admin account can't be disabled. Its env code is always a way back in.",
    );
  }

  if (account.id === BUILT_IN_DEVELOPER_ID && patch.role !== undefined) {
    throw new AccountRuleError("The built-in developer account is always a developer.");
  }
}

async function logAccountUpdate(
  record: AccountRecord,
  patch: AccountPatch,
  changed: string[],
  actor: CurrentUser,
): Promise<void> {
  const data = { accountId: record.id, role: record.role, changed };

  if (patch.status === "disabled") {
    await logEvent({
      category: "auth",
      event: "auth.account.disabled",
      level: "warn",
      message: `${actor.name} disabled the account "${record.name}". Its sessions have ended.`,
      actorId: actor.id,
      actorRole: actor.role,
      data,
    });
    return;
  }

  await logEvent({
    category: "auth",
    event: patch.status === "active" ? "auth.account.enabled" : "auth.account.updated",
    message:
      patch.status === "active"
        ? `${actor.name} enabled the account "${record.name}".`
        : `${actor.name} updated the account "${record.name}" (${changed.join(", ")}).`,
    actorId: actor.id,
    actorRole: actor.role,
    data,
  });
}

// Database errors the admin can act on: the table is missing (migrations
// not run yet), or a change breaks a rule the table enforces.
async function withAccountsTable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUndefinedTable(error)) {
      throw new AccountsNotReadyError();
    }

    if (isRoleCheckViolation(error)) {
      throw new AccountsNotReadyError(USER_ROLE_NOT_READY_MESSAGE);
    }

    if (isCheckViolation(error)) {
      throw new AccountRuleError("That change isn't allowed for this account.");
    }

    throw error;
  }
}

function codeResponse(record: AccountRecord, code: string, actor: CurrentUser): AccountCodeResponse {
  return {
    account: toAccountItem(record, actor),
    code,
    signInUrl: `${getInvitationSiteUrl()}/sign-in`,
  };
}

function toAccountItem(record: AccountRecord, actor: CurrentUser): AccountItem {
  return {
    id: record.id,
    name: record.name,
    email: record.email,
    role: record.role,
    status: record.status,
    builtIn: isBuiltInAccountId(record.id),
    signInMethod: signInMethodFor(record),
    codeSetAt: record.codeSetAt,
    lastSignInAt: record.lastSignInAt,
    createdAt: record.createdAt,
    isSelf: record.id === actor.id,
  };
}

function signInMethodFor(record: AccountRecord): AccountSignInMethod {
  if (record.id === BUILT_IN_ADMIN_ID) {
    return "env_admin";
  }

  if (record.id === BUILT_IN_DEVELOPER_ID) {
    return getAccessCodes().developer !== null ? "env_developer" : "none";
  }

  return record.hasCode ? "account" : "none";
}

const ROLE_WITH_ARTICLE: Record<AccessRole, string> = {
  admin: "an admin",
  developer: "a developer",
  user: "a user",
};

function roleWithArticle(role: AccessRole): string {
  return ROLE_WITH_ARTICLE[role];
}
