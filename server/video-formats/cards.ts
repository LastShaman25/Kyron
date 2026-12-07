import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import type { VideoFormat } from "@/types/api";

import { type TextBox, VIDEO_FORMAT_SPECS, type VideoFormatAsset } from "./formats";

const WIDTH = 1920;
const HEIGHT = 1080;
const FONT_FAMILY = "Course Studio Sans";
const MAX_FONT_SIZE = 104;
const MIN_FONT_SIZE = 52;
const LINE_HEIGHT = 1.15;
const MAX_TITLE_LENGTH = 160;

let fontRegistered = false;

function assetPath(...parts: string[]): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "assets", "video-formats", ...parts);
}

// A format's page as exported from its PowerPoint template, or its logo.
export async function readFormatPage(format: VideoFormat, page: VideoFormatAsset): Promise<Buffer> {
  return readFile(assetPath(format, `${page}.png`));
}

// The opening page with the course title, and the closing page with its
// closing words where the template leaves them out, as 1920x1080 PNG.
export async function renderFormatCard(
  format: VideoFormat,
  page: "beginning" | "ending",
  courseTitle: string,
): Promise<Buffer> {
  const spec = VIDEO_FORMAT_SPECS[format];
  const text =
    page === "beginning"
      ? { text: courseTitle.trim().slice(0, MAX_TITLE_LENGTH), box: spec.titleBox, color: spec.titleColor }
      : spec.closingText;
  const background = await readFormatPage(format, page);

  if (!text?.text) {
    return background;
  }

  const { createCanvas, GlobalFonts, loadImage } = await import("@napi-rs/canvas");

  if (!fontRegistered) {
    GlobalFonts.registerFromPath(assetPath("fonts", "LiberationSans-Regular.ttf"), FONT_FAMILY);
    fontRegistered = true;
  }

  const canvas = createCanvas(WIDTH, HEIGHT);
  const context = canvas.getContext("2d");

  context.drawImage(await loadImage(background), 0, 0, WIDTH, HEIGHT);
  context.fillStyle = text.color;
  context.textBaseline = "top";

  const layout = fitText(
    text.text,
    text.box,
    (size) => {
      context.font = `${size}px "${FONT_FAMILY}"`;
    },
    (value) => context.measureText(value).width,
  );

  context.font = `${layout.size}px "${FONT_FAMILY}"`;
  layout.lines.forEach((line, index) => {
    context.fillText(line, text.box.x, layout.top + index * layout.size * LINE_HEIGHT);
  });

  return canvas.toBuffer("image/png");
}

// The largest font size at which the text wraps into the box, its lines, and
// where the block starts so it sits at the bottom of the box (as the title
// placeholders are anchored). Words longer than a line are cut.
export function fitText(
  text: string,
  box: TextBox,
  setSize: (size: number) => void,
  measure: (value: string) => number,
): { size: number; lines: string[]; top: number } {
  for (let size = MAX_FONT_SIZE; size >= MIN_FONT_SIZE; size -= 4) {
    setSize(size);

    const lines = wrap(text, box.width, measure);
    const blockHeight = lines.length * size * LINE_HEIGHT;

    if (blockHeight <= box.height) {
      return { size, lines, top: box.y + box.height - blockHeight };
    }
  }

  setSize(MIN_FONT_SIZE);

  const maxLines = Math.max(1, Math.floor(box.height / (MIN_FONT_SIZE * LINE_HEIGHT)));
  const wrapped = wrap(text, box.width, measure);
  const lines = wrapped.slice(0, maxLines);
  const last = lines.length - 1;

  // Text was left out: the last shown line ends in an ellipsis.
  if (wrapped.length > maxLines) {
    lines[last] = ellipsize(`${lines[last]}…`, box.width, measure, true);
  }

  return { size: MIN_FONT_SIZE, lines, top: box.y + box.height - lines.length * MIN_FONT_SIZE * LINE_HEIGHT };
}

function wrap(text: string, width: number, measure: (value: string) => number): string[] {
  const lines: string[] = [];
  let line = "";

  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;

    if (measure(next) <= width || !line) {
      line = measure(next) <= width ? next : ellipsize(word, width, measure);
    } else {
      lines.push(line);
      line = measure(word) <= width ? word : ellipsize(word, width, measure);
    }
  }

  return line ? [...lines, line] : lines;
}

// Shortens text to fit the width, ending in an ellipsis when cut. With
// endsInEllipsis the text already ends in one, which is kept.
function ellipsize(
  text: string,
  width: number,
  measure: (value: string) => number,
  endsInEllipsis = false,
): string {
  const body = endsInEllipsis ? text.slice(0, -1) : text;

  if (!endsInEllipsis && measure(body) <= width) {
    return body;
  }

  let value = body;

  while (value.length > 1 && measure(`${value.trimEnd()}…`) > width) {
    value = value.slice(0, -1);
  }

  return `${value.trimEnd()}…`;
}
