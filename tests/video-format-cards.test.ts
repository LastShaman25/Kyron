import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { fitText, readFormatPage, renderFormatCard } from "@/server/video-formats/cards";
import { VIDEO_FORMAT_PAGES } from "@/server/video-formats/formats";
import { VIDEO_FORMATS } from "@/types/api";

const PNG_SIGNATURE = "89504e470d0a1a0a";

function pngSize(buffer: Buffer): { width: number; height: number } {
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

describe("video format pages", () => {
  it("has every page of every format as a 1920x1080 PNG", async () => {
    for (const format of VIDEO_FORMATS) {
      for (const page of VIDEO_FORMAT_PAGES) {
        const image = await readFormatPage(format, page);

        expect(image.subarray(0, 8).toString("hex"), `${format} ${page}`).toBe(PNG_SIGNATURE);
        expect(pngSize(image), `${format} ${page}`).toEqual({ width: 1920, height: 1080 });
      }
    }
  });

  it("draws the course title on the opening page", async () => {
    const plain = await readFormatPage("cpe", "beginning");
    const card = await renderFormatCard("cpe", "beginning", "Introduction to Partial Differential Equations");

    expect(pngSize(card)).toEqual({ width: 1920, height: 1080 });
    expect(card.equals(plain)).toBe(false);
  });

  it("keeps a closing page that already has its words, and adds them where missing", async () => {
    expect((await renderFormatCard("stevens", "ending", "Any")).equals(await readFormatPage("stevens", "ending"))).toBe(true);
    expect((await renderFormatCard("cpe", "ending", "Any")).equals(await readFormatPage("cpe", "ending"))).toBe(false);
  });
});

describe("fitting a title into its box", () => {
  // Every character is half the font size wide.
  let size = 0;
  const setSize = (next: number) => {
    size = next;
  };
  const measure = (value: string) => value.length * size * 0.5;
  const box = { x: 100, y: 400, width: 1000, height: 360 };

  it("uses the largest size that fits and anchors the block to the bottom", () => {
    const layout = fitText("Short title", box, setSize, measure);

    expect(layout.size).toBe(104);
    expect(layout.lines).toEqual(["Short title"]);
    expect(layout.top + layout.size * 1.15).toBeCloseTo(box.y + box.height);
  });

  it("wraps and shrinks a long title, and cuts what still does not fit", () => {
    const long = "Introduction to Partial Differential Equations for Engineers and Applied Scientists";
    const layout = fitText(long, box, setSize, measure);

    expect(layout.size).toBeLessThan(104);
    expect(layout.lines.every((line) => measure(line) <= box.width)).toBe(true);

    const huge = fitText(Array.from({ length: 60 }, () => "word").join(" "), box, setSize, measure);

    expect(huge.size).toBe(52);
    expect(huge.lines.at(-1)?.endsWith("…")).toBe(true);
  });
});
