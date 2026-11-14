import { describe, expect, it } from "vitest";

import {
  ACCESS_ROLES,
  canReviewTeamWork,
  canViewLogs,
  DEFAULT_NEW_ACCOUNT_ROLE,
  isAccessRole,
  ROLE_LABELS,
} from "@/lib/roles";

describe("account roles", () => {
  it("lists User, Developer and Admin, least access first, each with a label", () => {
    expect(ACCESS_ROLES.map((role) => ROLE_LABELS[role])).toEqual(["User", "Developer", "Admin"]);
  });

  it("starts new accounts as User", () => {
    expect(DEFAULT_NEW_ACCOUNT_ROLE).toBe("user");
  });

  it("opens Logs to the admin and developers only", () => {
    expect(canViewLogs("admin")).toBe(true);
    expect(canViewLogs("developer")).toBe(true);
    expect(canViewLogs("user")).toBe(false);
  });

  it("shows the whole team's QA and render jobs to every role", () => {
    for (const role of ACCESS_ROLES) {
      expect(canReviewTeamWork(role), role).toBe(true);
    }
  });

  it("recognises only the three roles", () => {
    for (const role of ACCESS_ROLES) {
      expect(isAccessRole(role)).toBe(true);
    }

    for (const value of ["owner", "Admin", "USER", "", null, undefined, 1]) {
      expect(isAccessRole(value), String(value)).toBe(false);
    }
  });
});
