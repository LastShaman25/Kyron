import type {
  AccessRole,
  AccountItem,
  CreateAccountRequest,
  UpdateAccountRequest,
} from "@/types/api";

// Pure helpers for the Accounts page: labels, the actions each account
// allows, and the invitation text. The server enforces the same rules.

export const ROLE_LABELS: Record<AccessRole, string> = {
  admin: "Admin",
  developer: "Developer",
};

// tone is a Badge variant.
export type AccountBadge = {
  label: "Built-in" | "You" | "Disabled";
  tone: "outline" | "warning";
};

export type AccountActions = {
  changeRole: boolean;
  newCode: boolean;
  disable: boolean;
  enable: boolean;
};

export type AccountFormFields = {
  name: string;
  email: string;
  role: AccessRole;
};

export type CodeMode = "generate" | "type";

export type NewAccountFields = AccountFormFields & {
  codeMode: CodeMode;
  code: string;
};

export function accountBadges(account: AccountItem): AccountBadge[] {
  const badges: AccountBadge[] = [];

  if (account.builtIn) {
    badges.push({ label: "Built-in", tone: "outline" });
  }

  if (account.isSelf) {
    badges.push({ label: "You", tone: "outline" });
  }

  if (account.status === "disabled") {
    badges.push({ label: "Disabled", tone: "warning" });
  }

  return badges;
}

// You can't change your own role or disable yourself. The built-in admin is
// always an active admin; the built-in developer is always a developer. The
// built-ins sign in with the env codes, so they never get a new code here.
export function allowedActions(account: AccountItem): AccountActions {
  const isBuiltInAdmin = account.builtIn && account.role === "admin";

  return {
    changeRole: !account.builtIn && !account.isSelf,
    newCode: !account.builtIn,
    disable: account.status === "active" && !account.isSelf && !isBuiltInAdmin,
    enable: account.status === "disabled",
  };
}

// Why the role can't be changed, or null when it can.
export function roleLockedReason(account: AccountItem): string | null {
  if (account.isSelf) {
    return "You can't change your own role.";
  }

  if (account.builtIn) {
    return account.role === "admin"
      ? "The built-in admin account is always an admin."
      : "The built-in developer account is always a developer.";
  }

  return null;
}

export function signInText(
  account: AccountItem,
  formatDate: (value: string) => string = formatAccountDate,
): string {
  switch (account.signInMethod) {
    case "env_admin":
      return "Signs in with the admin code in the env file (ACCESS_CODE_ADMIN).";
    case "env_developer":
      return "Signs in with the shared developer code in the env file (ACCESS_CODE_DEVELOPER).";
    case "account":
      return account.codeSetAt ? `Code set ${formatDate(account.codeSetAt)}.` : "Code set.";
    case "none":
      return account.builtIn
        ? "ACCESS_CODE_DEVELOPER is not set, so this account can't sign in."
        : "No code yet. Use New code to make one.";
  }
}

export function lastSignInText(
  account: AccountItem,
  formatDateTime: (value: string) => string = formatAccountDateTime,
): string {
  return account.lastSignInAt ? `Last sign-in ${formatDateTime(account.lastSignInAt)}.` : "Never signed in.";
}

export function newCodeWarning(account: AccountItem): string {
  const warning = account.isSelf
    ? "Your current code stops working. You stay signed in here."
    : `The current code stops working and ${account.name} is signed out.`;

  return account.status === "disabled" ? `${warning} ${DISABLED_CODE_NOTE}` : warning;
}

// A disabled account's code signs in only once the account is enabled again.
export const DISABLED_CODE_NOTE = "The account is disabled, so the new code works only after you enable it.";

export function disableWarning(account: AccountItem): string {
  return account.builtIn
    ? "The shared developer code stops working, and everyone using it is signed out."
    : `${account.name} is signed out and can't sign in until the account is enabled again.`;
}

export function invitationText(signInUrl: string, code: string): string {
  return `Sign in at ${signInUrl} with this code: ${code}`;
}

// An invitation to localhost only works on the admin's own computer.
export function isLocalAddress(address: string): boolean {
  let hostname: string;

  try {
    hostname = new URL(address).hostname.toLowerCase();
  } catch {
    return false;
  }

  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

export function editFieldsFor(account: AccountItem): AccountFormFields {
  return { name: account.name, email: account.email ?? "", role: account.role };
}

// Only what changed, or null when nothing did. An empty email clears it.
export function accountChanges(
  account: AccountItem,
  fields: AccountFormFields,
): UpdateAccountRequest | null {
  const changes: UpdateAccountRequest = {};
  const name = fields.name.trim();
  const email = fields.email.trim().toLowerCase() || null;

  if (name !== account.name) {
    changes.name = name;
  }

  if (email !== account.email) {
    changes.email = email;
  }

  if (allowedActions(account).changeRole && fields.role !== account.role) {
    changes.role = fields.role;
  }

  return Object.keys(changes).length > 0 ? changes : null;
}

export function newAccountRequest(fields: NewAccountFields): CreateAccountRequest {
  const email = fields.email.trim();
  const code = fields.code.trim();

  return {
    name: fields.name.trim(),
    role: fields.role,
    ...(email ? { email } : {}),
    ...(fields.codeMode === "type" && code ? { code } : {}),
  };
}

export function upsertAccount(accounts: AccountItem[], account: AccountItem): AccountItem[] {
  return accounts.some((item) => item.id === account.id)
    ? accounts.map((item) => (item.id === account.id ? account : item))
    : [...accounts, account];
}

export function formatAccountDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

export function formatAccountDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(value),
  );
}

export function messageFromError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
