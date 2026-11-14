import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  ACCOUNT_CODE_ALPHABET,
  checkTypedAccountCode,
  generateAccountCode,
  hashAccountCode,
  normalizeAccountCode,
} from "@/server/accounts/codes";

const envCodes = { admin: "CPE-Admin-Code", developer: "cpe test code" };

describe("account codes", () => {
  it("generates XXXX-XXXX-XXXX from letters and digits that can't be mistaken", () => {
    for (let index = 0; index < 50; index += 1) {
      expect(generateAccountCode()).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    }

    expect(ACCOUNT_CODE_ALPHABET).not.toMatch(/[ILO01]/);
    expect(new Set(ACCOUNT_CODE_ALPHABET).size).toBe(ACCOUNT_CODE_ALPHABET.length);
  });

  it("draws every character from the random source", () => {
    const draws: number[] = [];
    const code = generateAccountCode((max) => {
      draws.push(max);
      return draws.length - 1;
    });

    expect(draws).toHaveLength(12);
    expect(draws.every((max) => max === ACCOUNT_CODE_ALPHABET.length)).toBe(true);
    expect(code).toBe("ABCD-EFGH-JKMN");
  });

  it("ignores case, spaces and dashes", () => {
    expect(normalizeAccountCode(" abcd-efgh-jkmn ")).toBe("ABCDEFGHJKMN");
    expect(normalizeAccountCode("ABCD EFGH\tJKMN")).toBe("ABCDEFGHJKMN");
    expect(normalizeAccountCode("abcd–efgh—jkmn")).toBe("ABCDEFGHJKMN");
    expect(normalizeAccountCode(" - ")).toBe("");
  });

  it("hashes the normalized code with a fixed prefix", () => {
    const expected = createHash("sha256").update("cpe-access-code:v1:ABCDEFGHJKMN").digest("hex");

    expect(hashAccountCode("ABCDEFGHJKMN")).toBe(expected);
    expect(hashAccountCode(normalizeAccountCode("abcd-efgh-jkmn"))).toBe(expected);
    expect(hashAccountCode("ABCDEFGHJKMP")).not.toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("typed account codes", () => {
  it("accepts 8 to 64 letters or numbers and returns the normalized code", () => {
    expect(checkTypedAccountCode("team-2026-blue", envCodes)).toEqual({ ok: true, code: "TEAM2026BLUE" });
    expect(checkTypedAccountCode("abcd 1234", envCodes)).toEqual({ ok: true, code: "ABCD1234" });
    expect(checkTypedAccountCode("A".repeat(64), envCodes).ok).toBe(true);
  });

  it("refuses short, long or punctuated codes", () => {
    for (const code of ["abc-123", "", "A".repeat(65), "pass_word!", "café-code-1"]) {
      expect(checkTypedAccountCode(code, envCodes), code).toMatchObject({ ok: false, reason: "format" });
    }
  });

  it("refuses a code that matches an env code, ignoring case, spaces and dashes", () => {
    expect(checkTypedAccountCode("cpe admin code", envCodes)).toMatchObject({ ok: false, reason: "reserved" });
    expect(checkTypedAccountCode("CPE-TEST-CODE", envCodes)).toMatchObject({ ok: false, reason: "reserved" });
    expect(checkTypedAccountCode("CPE-TEST-CODE", { admin: "CPE-Admin-Code", developer: null })).toEqual({
      ok: true,
      code: "CPETESTCODE",
    });
  });
});
