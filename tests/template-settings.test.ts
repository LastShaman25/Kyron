import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { presentation } from "@/server/kyron-content/records";
import { containsGenerateFlag, isScenePictureRedraw } from "@/server/kyron-mcp/qa-tools";
import {
  besideTemplateSetup,
  coversTemplate,
  describeTemplateSettings,
  FORMAT_CLOSING_TITLE,
  FORMAT_OPENING_TITLE,
  templateSettingNeeds,
} from "@/server/qa/scene-layouts";

const READY = {
  slide_template: "custom_background",
  custom_video_background_image_url: "https://signed.example/background.png",
  should_scenes_show_bg_texture: false,
  should_scenes_show_logo: false,
  logo_image_overridden: true,
};

describe("the template's lesson settings in Kyron", () => {
  it("needs nothing once the theme, its background, the texture and the logo are in place", () => {
    expect(templateSettingNeeds(READY)).toEqual([]);
  });

  it("needs everything on a lesson in Kyron's own look", () => {
    expect(templateSettingNeeds({ slide_template: "doodle", should_scenes_show_bg_texture: true })).toEqual([
      "theme",
      "background",
      "texture",
      "logo",
    ]);
    expect(templateSettingNeeds(null)).toEqual(["theme", "background", "texture", "logo"]);
  });

  it("turns the doodle texture off and sets the template's logo on a course themed before (draft 14951)", () => {
    expect(templateSettingNeeds({ ...READY, should_scenes_show_bg_texture: true, logo_image_overridden: false })).toEqual([
      "texture",
      "logo",
    ]);
  });

  it("leaves a person's own choices alone: Kyron's logo switched on, or a logo of their own", () => {
    expect(templateSettingNeeds({ ...READY, should_scenes_show_logo: true })).toEqual([]);
    expect(templateSettingNeeds({ ...READY, should_scenes_show_logo: undefined })).toEqual([]);
  });

  it("puts the background back when Kyron has none, and sets the logo when it is the organization's", () => {
    expect(templateSettingNeeds({ ...READY, custom_video_background_image_url: null })).toEqual(["background"]);
    expect(templateSettingNeeds({ ...READY, custom_video_background_image_url: "  " })).toEqual(["background"]);
    expect(templateSettingNeeds({ ...READY, logo_image_overridden: false })).toEqual(["logo"]);
    // Kyron leaves the texture on unless told otherwise.
    expect(templateSettingNeeds({ ...READY, should_scenes_show_bg_texture: undefined })).toEqual(["texture"]);
  });

  it("words what was set, telling the background only when it was sent again", () => {
    expect(describeTemplateSettings(["background", "texture", "logo"], false)).toEqual([
      "background page sent to Kyron again",
      "Kyron's doodle background texture turned off",
      "template logo set as the lesson's logo, in place of the organization's",
    ]);
    expect(describeTemplateSettings(["theme", "background", "texture"], true)).toEqual([
      "Kyron's doodle background texture turned off",
    ]);
    expect(describeTemplateSettings([], false)).toEqual([]);
  });
});

describe("scenes whose picture hides the template", () => {
  it("are content scenes in Full Image, never the template's own pages", () => {
    expect(coversTemplate({ title: "Equilibrium Reference", layout: "image_full" })).toBe(true);
    expect(coversTemplate({ title: FORMAT_OPENING_TITLE, layout: "image_full" })).toBe(false);
    expect(coversTemplate({ title: FORMAT_CLOSING_TITLE, layout: "image_full" })).toBe(false);
    expect(coversTemplate({ title: "Turning Points", layout: "image_left" })).toBe(false);
    expect(coversTemplate({ title: null, layout: null })).toBe(false);
  });

  it("move to Image Left with the whole picture shown, bringing a hidden presenter back", () => {
    expect(besideTemplateSetup({ avatarStyle: "circular" })).toEqual({ scene_layout: "image_left", scene_image_fit: "contain" });
    expect(besideTemplateSetup({ avatarStyle: "invisible" })).toEqual({
      scene_layout: "image_left",
      scene_image_fit: "contain",
      avatar_style: "circular",
    });
    expect(besideTemplateSetup({ avatarStyle: null })).toMatchObject({ avatar_style: "circular" });
  });
});

describe("the one generate flag QA may send", () => {
  const redraw = (overrides: Record<string, unknown> = {}) => ({
    id: 510408,
    lesson_lock_version: 7,
    lecture_video: { scenes: [{ id: 620258, generate_scene_image: true }] },
    ...overrides,
  });

  it("is a single scene's picture redraw, exactly", () => {
    expect(containsGenerateFlag(redraw())).toBe(true);
    expect(isScenePictureRedraw("update_lesson_activity", redraw())).toBe(true);
    expect(isScenePictureRedraw("update_lesson_activity", { id: 1, lesson_lock_version: 2, question_video: { scenes: [{ id: 3, generate_scene_image: true }] } })).toBe(true);
  });

  it("refuses anything more, or anything else", () => {
    const refused: Array<[string, Record<string, unknown>]> = [
      ["update_lesson", redraw()],
      ["update_lesson_activity", { ...redraw(), name: "Renamed" }],
      ["update_lesson_activity", redraw({ lecture_video: { scenes: [{ id: 620258, generate_scene_image: true }], generate_video: true } })],
      ["update_lesson_activity", redraw({ lecture_video: { scenes: [{ id: 620258, generate_scene_image: true, generate_scene_assets: true }] } })],
      ["update_lesson_activity", redraw({ lecture_video: { scenes: [{ id: 620258, generate_scene_image: true, scene_title: "New" }] } })],
      ["update_lesson_activity", redraw({ lecture_video: { scenes: [{ id: 1, generate_scene_image: true }, { id: 2, generate_scene_image: true }] } })],
      ["update_lesson_activity", redraw({ lecture_video: { scenes: [{ id: 620258, generate_video: true }] } })],
      ["update_lesson_activity", redraw({ lecture_video: { scenes: [{ id: "620258", generate_scene_image: true }] } })],
      ["update_lesson_activity", { id: 510408, lecture_video: { scenes: [{ id: 620258, generate_scene_image: true }] } }],
      ["update_lesson_activity", { id: 510408, lesson_lock_version: 7, responses: { scenes: [{ id: 1, generate_scene_image: true }] } }],
      // A generate flag in place of the lock version, or a second video part.
      ["update_lesson_activity", { id: 1, lecture_video: { scenes: [{ id: 2, generate_scene_image: true }] }, generate_lecture_video: true }],
      ["update_lesson_activity", { id: 1, lecture_video: { scenes: [{ id: 2, generate_scene_image: true }] }, question_video: { scenes: [{ id: 3, generate_video: true }] } }],
      ["update_lesson_activity", { id: 1, lesson_lock_version: "7", lecture_video: { scenes: [{ id: 2, generate_scene_image: true }] } }],
    ];

    for (const [name, args] of refused) {
      expect(isScenePictureRedraw(name, args), JSON.stringify(args)).toBe(false);
    }
  });
});

describe("the templates' logos", () => {
  it("are PNGs for both templates", async () => {
    const { readFormatPage } = await import("@/server/video-formats/cards");

    for (const format of ["cpe", "stevens"] as const) {
      expect([...(await readFormatPage(format, "logo")).subarray(0, 4)], format).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }
  });
});

describe("the template settings on Check content & scenes", () => {
  it("shows what Kyron will draw: its background picture, its doodle texture and whose logo", () => {
    const shown = (lesson: Record<string, unknown>) => Object.fromEntries(presentation(lesson).map((item) => [item.label, item.value]));

    expect(shown(READY)).toMatchObject({
      "Background picture": "Set",
      "Doodle background texture": "No",
      "Logo on scenes": "No",
      Logo: "The lesson's own",
    });
    expect(
      shown({ ...READY, custom_video_background_image_url: null, should_scenes_show_bg_texture: true, logo_image_overridden: false }),
    ).toMatchObject({ "Background picture": "Not set", "Doodle background texture": "Yes", Logo: "The organization's" });
    // A background picture only means something on the custom-background theme.
    expect(shown({ slide_template: "doodle" })).not.toHaveProperty("Background picture");
  });
});
