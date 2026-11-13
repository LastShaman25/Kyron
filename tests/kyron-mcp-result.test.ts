import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { jsonWithoutNul, withoutNulCharacters } from "@/lib/nul-characters";
import { readToolResultData } from "@/server/kyron-mcp/mcp-client";

// Draft 14854: Kyron's narration carried a NUL where the backslash of \ldots
// belonged, and Postgres refused to store QA's snapshot.
const narration = "it can be written as Lu=f(x_1,\u0000ldots,x_n) for some linear operator L";
const cleaned = "it can be written as Lu=f(x_1,ldots,x_n) for some linear operator L";

describe("NUL characters in what Kyron returns", () => {
  it("are dropped from JSON text, at any depth", () => {
    const record = { id: 506137, lecture_video: { scenes: [{ scene_order: 1, scene_narration: narration }] } };
    const data = readToolResultData("get_lesson_activity", {
      content: [{ type: "text", text: JSON.stringify(record) }],
    });

    expect(data).toEqual({ id: 506137, lecture_video: { scenes: [{ scene_order: 1, scene_narration: cleaned }] } });
    expect(JSON.stringify(data)).not.toContain("\\u0000");
  });

  it("are dropped from structured content", () => {
    const data = readToolResultData("get_lesson", {
      content: [],
      structuredContent: { name: "PDEs\u0000", tags: ["a\u0000b", 3, null, true] },
    });

    expect(data).toEqual({ name: "PDEs", tags: ["ab", 3, null, true] });
  });

  it("leave other text as it is, a written backslash-u included", () => {
    const value = { text: "Lu = f \\(x\\) and \\u0000 typed out", count: 2 };

    expect(withoutNulCharacters(value)).toEqual(value);
  });
});

describe("JSON for the database", () => {
  it("drops NUL characters but keeps everything else", () => {
    const snapshot = { id: "s1", activities: [{ narration, onScreenText: null, order: 0 }] };
    const json = jsonWithoutNul(snapshot);

    expect(json).not.toContain("\\u0000");
    expect(JSON.parse(json)).toEqual({ id: "s1", activities: [{ narration: cleaned, onScreenText: null, order: 0 }] });
  });
});
