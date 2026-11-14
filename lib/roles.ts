import type { AccessRole } from "@/types/api";

// The account roles and what each may open. Shared by the server and the
// browser, so a role rule lives in one place.
//
// - Admin: everything, including Kyron, Accounts and the admin-only QA steps.
// - Developer: everything except the admin-only parts.
// - User: the same as Developer, without Logs.

// Least to most access: the order the Accounts page lists them.
export const ACCESS_ROLES = ["user", "developer", "admin"] as const satisfies readonly AccessRole[];

export const ROLE_LABELS: Record<AccessRole, string> = {
  admin: "Admin",
  developer: "Developer",
  user: "User",
};

// New accounts start with the least access; pick Developer for Logs.
export const DEFAULT_NEW_ACCOUNT_ROLE: AccessRole = "user";

// Who can open Logs: the page, the sidebar link and the /api/logs routes.
export const LOG_VIEWER_ROLES = ["admin", "developer"] as const satisfies readonly AccessRole[];

// Who sees everyone's QA checks, defects and render jobs, not only their own.
export const TEAM_REVIEWER_ROLES = ["admin", "developer", "user"] as const satisfies readonly AccessRole[];

export function isAccessRole(value: unknown): value is AccessRole {
  return (ACCESS_ROLES as readonly unknown[]).includes(value);
}

export function canViewLogs(role: AccessRole): boolean {
  return (LOG_VIEWER_ROLES as readonly AccessRole[]).includes(role);
}

export function canReviewTeamWork(role: AccessRole): boolean {
  return (TEAM_REVIEWER_ROLES as readonly AccessRole[]).includes(role);
}
