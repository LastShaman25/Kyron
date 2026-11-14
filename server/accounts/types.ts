import type { AccessRole, AccountStatus } from "@/types/api";

// "CPE Admin" and "CPE Test": they sign in with the env codes, never with a
// stored code, and existing drafts belong to them.
export const BUILT_IN_ACCOUNT_IDS = ["access-admin", "access-developer"] as const;

export type BuiltInAccountId = (typeof BUILT_IN_ACCOUNT_IDS)[number];

export function isBuiltInAccountId(id: string): id is BuiltInAccountId {
  return (BUILT_IN_ACCOUNT_IDS as readonly string[]).includes(id);
}

// What a session needs from an account.
export type SessionAccount = {
  id: string;
  name: string;
  email: string | null;
  role: AccessRole;
  status: AccountStatus;
  sessionVersion: number;
};

// An account as the Accounts page sees it. The code hash is never included;
// hasCode only says whether one is set.
export type AccountRecord = SessionAccount & {
  hasCode: boolean;
  codeSetAt: string | null;
  lastSignInAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type NewAccount = {
  id: string;
  name: string;
  email: string | null;
  role: AccessRole;
  codeHash: string;
  createdBy: string;
};

// Fields left out stay as they are. email: null clears the email.
export type AccountPatch = {
  name?: string;
  email?: string | null;
  role?: AccessRole;
  status?: AccountStatus;
};
