import { describe, expect, it } from "vitest";

import { isRequestOnly, referenceKind, REQUEST_MAX_CHARS, WORKSPACE_SOURCE_TITLE } from "@/server/qa/reference-kinds";

const prompt = "Build a course of ODE for sophomore.";

describe("a prompt alone is a request, not a source", () => {
  it("calls short pasted text with no file a request, and anything else material", () => {
    expect(referenceKind(prompt, 0)).toBe("request");
    expect(referenceKind(prompt, 1)).toBe("material");
    expect(referenceKind("x".repeat(REQUEST_MAX_CHARS), 0)).toBe("material");
    expect(referenceKind("x".repeat(REQUEST_MAX_CHARS - 1), 0)).toBe("request");
  });

  it("is request-only when every reference is a request", () => {
    expect(isRequestOnly([{ title: WORKSPACE_SOURCE_TITLE, text: prompt, kind: "request" }])).toBe(true);
    expect(
      isRequestOnly([
        { title: WORKSPACE_SOURCE_TITLE, text: prompt, kind: "material" },
        { title: "notes.pdf", text: "Chapter 1", kind: "material" },
      ]),
    ).toBe(false);
    expect(isRequestOnly([])).toBe(false);
  });

  it("judges snapshots saved before kinds existed from their one workspace text", () => {
    // The ODE course's snapshots: one short workspace text, no kind.
    expect(isRequestOnly([{ title: WORKSPACE_SOURCE_TITLE, text: prompt }])).toBe(true);
    expect(isRequestOnly([{ title: WORKSPACE_SOURCE_TITLE, text: "x".repeat(2_000) }])).toBe(false);
    expect(isRequestOnly([{ title: WORKSPACE_SOURCE_TITLE, text: prompt }, { title: "test_course.pdf", text: "…" }])).toBe(false);
    expect(isRequestOnly([{ title: "Pasted reference", text: prompt }])).toBe(false);
  });
});
