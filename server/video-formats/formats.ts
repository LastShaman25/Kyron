import type { VideoFormat } from "@/types/api";

// Pages exported at 1920x1080 from the CPE and Stevens PowerPoint templates
// (assets/video-formats/<format>/), and where text goes on them, in pixels.
export type TextBox = { x: number; y: number; width: number; height: number };

export type VideoFormatSpec = {
  // Kyron lesson theme colors for scenes drawn on the background.
  primaryColor: string;
  textColor: string;
  // The course title on the opening page.
  titleBox: TextBox;
  titleColor: string;
  // Text drawn on the closing page; null when the template carries it.
  closingText: { text: string; box: TextBox; color: string } | null;
};

export const VIDEO_FORMAT_SPECS: Record<VideoFormat, VideoFormatSpec> = {
  cpe: {
    primaryColor: "#A32638",
    textColor: "#363D45",
    // The template's title placeholder: bottom-left of the slate cover.
    titleBox: { x: 105, y: 439, width: 1129, height: 376 },
    titleColor: "#E4E5E6",
    closingText: { text: "Thank you", box: { x: 105, y: 76, width: 1129, height: 232 }, color: "#E4E5E6" },
  },
  stevens: {
    primaryColor: "#A32537",
    textColor: "#363D45",
    // The layout's title placeholder, right of the faded tower.
    titleBox: { x: 670, y: 395, width: 1146, height: 324 },
    titleColor: "#FFFFFF",
    // The template's closing page already says "Thank you!".
    closingText: null,
  },
};

export const VIDEO_FORMAT_PAGES = ["beginning", "background", "ending"] as const;
export type VideoFormatPage = (typeof VIDEO_FORMAT_PAGES)[number];

// The template's logo (assets/video-formats/<format>/logo.png): the lesson's
// own logo in Kyron, which Kyron draws in the corner of its own title cards.
export type VideoFormatAsset = VideoFormatPage | "logo";
