import { describe, expect, it } from "vitest";

import {
  accountBadges,
  accountChanges,
  allowedActions,
  disableWarning,
  editFieldsFor,
  invitationText,
  isLocalAddress,
  lastSignInText,
  newAccountRequest,
  newCodeWarning,
  roleLockedReason,
  signInText,
  upsertAccount,
} from "@/features/accounts/account-helpers";
import type { AccountItem } from "@/types/api";

function account(overrides: Partial<AccountItem> = {}): AccountItem {
  return {
    id: "0f6f2d4e-58b5-4c43-9d55-3f1b0c3ad1f2",
    name: "Dana Reviewer",
    email: "dana@example.com",
    role: "developer",
    status: "active",
    builtIn: false,
    signInMethod: "account",
    codeSetAt: "2026-11-14T10:00:00.000Z",
    lastSignInAt: null,
    createdAt: "2026-11-14T09:00:00.000Z",
    isSelf: false,
    ...overrides,
  };
}

const builtInAdmin = account({ id: "access-admin", name: "CPE Admin", role: "admin", builtIn: true, signInMethod: "env_admin" });
const builtInDeveloper = account({ id: "access-developer", name: "CPE Test", builtIn: true, signInMethod: "env_developer" });
const isoDate = (value: string) => value.slice(0, 10);

describe("account actions", () => {
  it("lets the admin do everything to an ordinary account", () => {
    expect(allowedActions(account())).toEqual({ changeRole: true, newCode: true, disable: true, enable: false });
    expect(allowedActions(account({ status: "disabled" }))).toMatchObject({ disable: false, enable: true });
  });

  it("never lets you change your own role or disable yourself", () => {
    expect(allowedActions(account({ isSelf: true, role: "admin" }))).toEqual({
      changeRole: false,
      newCode: true,
      disable: false,
      enable: false,
    });
    expect(roleLockedReason(account({ isSelf: true }))).toBe("You can't change your own role.");
  });

  it("keeps the built-ins on their env codes and roles", () => {
    expect(allowedActions(builtInAdmin)).toEqual({ changeRole: false, newCode: false, disable: false, enable: false });
    expect(allowedActions(builtInDeveloper)).toEqual({ changeRole: false, newCode: false, disable: true, enable: false });
    expect(roleLockedReason(builtInAdmin)).toBe("The built-in admin account is always an admin.");
    expect(roleLockedReason(builtInDeveloper)).toBe("The built-in developer account is always a developer.");
    expect(roleLockedReason(account())).toBeNull();
  });
});

describe("account labels", () => {
  it("shows Built-in, You and Disabled badges", () => {
    expect(accountBadges(account()).map((badge) => badge.label)).toEqual([]);
    expect(accountBadges({ ...builtInAdmin, isSelf: true }).map((badge) => badge.label)).toEqual(["Built-in", "You"]);
    expect(accountBadges(account({ status: "disabled" }))).toEqual([{ label: "Disabled", tone: "warning" }]);
  });

  it("says how each account signs in", () => {
    expect(signInText(account(), isoDate)).toBe("Code set 2026-11-14.");
    expect(signInText(account({ signInMethod: "none", codeSetAt: null }))).toBe("No code yet. Use New code to make one.");
    expect(signInText(builtInAdmin)).toContain("ACCESS_CODE_ADMIN");
    expect(signInText(builtInDeveloper)).toContain("ACCESS_CODE_DEVELOPER");
    expect(signInText({ ...builtInDeveloper, signInMethod: "none" })).toBe(
      "ACCESS_CODE_DEVELOPER is not set, so this account can't sign in.",
    );
    expect(lastSignInText(account())).toBe("Never signed in.");
    expect(lastSignInText(account({ lastSignInAt: "2026-11-14T11:00:00.000Z" }), isoDate)).toBe("Last sign-in 2026-11-14.");
  });

  it("warns before a new code or a disable signs people out", () => {
    expect(newCodeWarning(account())).toBe("The current code stops working and Dana Reviewer is signed out.");
    expect(newCodeWarning(account({ isSelf: true }))).toBe("Your current code stops working. You stay signed in here.");
    // A disabled account's new code works only once it is enabled again.
    expect(newCodeWarning(account({ status: "disabled" }))).toBe(
      "The current code stops working and Dana Reviewer is signed out. The account is disabled, so the new code works only after you enable it.",
    );
    expect(disableWarning(account())).toContain("Dana Reviewer is signed out");
    expect(disableWarning(builtInDeveloper)).toBe(
      "The shared developer code stops working, and everyone using it is signed out.",
    );
  });
});

describe("invitations", () => {
  it("puts the address and the code in one line", () => {
    expect(invitationText("https://kyron-neon.vercel.app/sign-in", "ABCD-EFGH-JKMN")).toBe(
      "Sign in at https://kyron-neon.vercel.app/sign-in with this code: ABCD-EFGH-JKMN",
    );
  });

  it("spots addresses that only work on this computer", () => {
    for (const address of [
      "http://localhost:3000/sign-in",
      "http://LOCALHOST:3000",
      "http://app.localhost:3000",
      "http://127.0.0.1:3000",
      "http://[::1]:3000",
    ]) {
      expect(isLocalAddress(address), address).toBe(true);
    }

    expect(isLocalAddress("https://kyron-neon.vercel.app/sign-in")).toBe(false);
    expect(isLocalAddress("not a url")).toBe(false);
  });
});

describe("form requests", () => {
  it("sends only the fields that changed", () => {
    const dana = account();

    expect(accountChanges(dana, editFieldsFor(dana))).toBeNull();
    expect(accountChanges(dana, { name: " Dana R. ", email: "dana@example.com", role: "developer" })).toEqual({
      name: "Dana R.",
    });
    expect(accountChanges(dana, { name: "Dana Reviewer", email: "  ", role: "admin" })).toEqual({
      email: null,
      role: "admin",
    });
    expect(accountChanges(account({ email: null }), { name: "Dana Reviewer", email: "Dana@Example.com", role: "developer" })).toEqual({
      email: "dana@example.com",
    });
  });

  it("never sends a role change that isn't allowed", () => {
    expect(accountChanges(builtInDeveloper, { name: "CPE Test", email: "dana@example.com", role: "admin" })).toBeNull();
    expect(accountChanges(account({ isSelf: true }), { name: "Dana Reviewer", email: "dana@example.com", role: "admin" })).toBeNull();
  });

  it("builds a new-account request, with a code only when one is typed", () => {
    const fields = { name: " Sam ", email: " ", role: "developer" as const, codeMode: "generate" as const, code: "ignored" };

    expect(newAccountRequest(fields)).toEqual({ name: "Sam", role: "developer" });
    expect(newAccountRequest({ ...fields, email: "sam@example.com", codeMode: "type", code: " team-sam-1 " })).toEqual({
      name: "Sam",
      role: "developer",
      email: "sam@example.com",
      code: "team-sam-1",
    });
  });

  it("replaces an account in the list, or adds a new one", () => {
    const dana = account();
    const other = account({ id: "6a1c3f0e-2b4d-4e8f-9a7b-1c2d3e4f5a6b", name: "Ada" });

    expect(upsertAccount([dana, other], { ...dana, status: "disabled" }).map((item) => item.status)).toEqual([
      "disabled",
      "active",
    ]);
    expect(upsertAccount([dana], other).map((item) => item.name)).toEqual(["Dana Reviewer", "Ada"]);
  });
});
