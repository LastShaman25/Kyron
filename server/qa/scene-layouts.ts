// The layouts a Kyron lesson's theme can draw, and the CPE/Stevens template's
// opening and closing pages. Pure: no Kyron calls.
//
// Kyron's update tool accepts every layout it has ever had, but each theme
// draws only some of them. The template's custom-background theme offers
// text_left, text_center, text_bottom, image_left and image_full (Kyron's own
// list, Dec 7, 2026). A scene in any other layout makes the whole activity's
// video fail to render ("No such file … brand_image_full_bleed_image"), so the
// list is read from Kyron for each course rather than kept here.

import type { KyronCourseReview, KyronReviewActivity, KyronReviewScene } from "@/types/api";

// The scenes the template adds, told apart by their titles.
export const FORMAT_OPENING_TITLE = "Course opening page";
export const FORMAT_CLOSING_TITLE = "Course closing page";

export type FormatPage = "opening" | "closing";

export function isFormatScene(title: string | null): boolean {
  return title === FORMAT_OPENING_TITLE || title === FORMAT_CLOSING_TITLE;
}

export function formatPageTitle(page: FormatPage): string {
  return page === "opening" ? FORMAT_OPENING_TITLE : FORMAT_CLOSING_TITLE;
}

// A full-frame page: Kyron's "Full Image" layout draws the scene's picture
// and nothing else (no title, no avatar once it is hidden).
export const FORMAT_PAGE_SETUP = {
  scene_layout: "image_full",
  avatar_style: "invisible",
  scene_image_fit: "cover",
} as const;

// Kyron's names for its layouts, as the review page shows them (the same
// table as features/template-review/scene-setup.ts): today's, as Kyron Studio
// names them, and older ones still on courses made before.
export const KYRON_LAYOUT_LABELS: Readonly<Record<string, string>> = {
  image_full: "Full Image",
  image_left: "Image Left",
  text_left: "Text Left",
  text_center: "Centered Text",
  text_bottom: "Text Bottom",
  intro: "Title",
  image_info: "Picture and text",
  full_bleed_image: "Full picture",
  big_point__question: "Big point",
  text_info: "Text",
};

export type ThemeLayout = { name: string; label: string };

// The layouts list_scene_layout_previews returned, names and labels only:
// each preview's HTML carries signed links, so it is never kept. Null when
// the answer is not a list of layouts.
export function parseThemeLayouts(value: unknown): ThemeLayout[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const layouts = value.flatMap((item): ThemeLayout[] => {
    const record = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
    const name = typeof record?.layout_name === "string" ? record.layout_name.trim() : "";
    const label = typeof record?.label === "string" ? record.label.trim() : "";

    return /^[a-z0-9_]{1,60}$/.test(name) ? [{ name, label: label.slice(0, 60) || layoutLabel(name) }] : [];
  });

  return layouts.length > 0 ? layouts : null;
}

export function layoutLabel(name: string): string {
  return KYRON_LAYOUT_LABELS[name] ?? name.replace(/_+/g, " ");
}

// "Full Image, Image Left, …" for a message.
export function layoutChoices(layouts: readonly ThemeLayout[]): string {
  return layouts.map((layout) => layout.label).join(", ");
}

// Activities that show a lecture video, where the pages can go.
export const LECTURE_STYLE_TYPES: ReadonlySet<string> = new Set(["introduction", "lecture", "conclusion"]);

// The lesson settings that put the CPE/Stevens template behind every scene:
// - theme: Kyron's custom-background theme;
// - background: the template's page (it carries the template's logo) as the
//   background picture, when Kyron has none;
// - texture: Kyron's generated doodle texture off, so its own title cards
//   ("doodle scenes") sit on the template too;
// - logo: the template's logo as the lesson's own logo, instead of the
//   organization's. Kyron's logo setting stays off (the page carries the
//   logo, and Kyron has no per-scene switch to spare the template's opening
//   and closing pages, which carry it too), but Kyron still draws the lesson's
//   logo in the corner of its own title cards: that corner shows the
//   template's logo now, not the organization's large picture.
export type TemplateSetting = "theme" | "background" | "texture" | "logo";

// The settings a lesson (Kyron's get_lesson) still needs, in that order. A
// person's own choices after that (a logo of their own, the logo switched on)
// are left alone.
export function templateSettingNeeds(lesson: Record<string, unknown> | null): TemplateSetting[] {
  const theme = lesson?.slide_template !== "custom_background";
  const hasBackground =
    typeof lesson?.custom_video_background_image_url === "string" && lesson.custom_video_background_image_url.trim() !== "";
  const needs: TemplateSetting[] = [];

  if (theme) {
    needs.push("theme");
  }

  if (theme || !hasBackground) {
    needs.push("background");
  }

  if (lesson?.should_scenes_show_bg_texture !== false) {
    needs.push("texture");
  }

  if (lesson?.logo_image_overridden !== true) {
    needs.push("logo");
  }

  return needs;
}

// What setting them did, in words for the run's record. The theme, and the
// background that comes with it, are told on their own ("background page
// added behind every scene").
export function describeTemplateSettings(settings: readonly TemplateSetting[], themeApplied: boolean): string[] {
  return settings.flatMap((setting) => {
    switch (setting) {
      case "theme":
        return [];
      case "background":
        return themeApplied ? [] : ["background page sent to Kyron again"];
      case "texture":
        return ["Kyron's doodle background texture turned off"];
      case "logo":
        return ["template logo set as the lesson's logo, in place of the organization's"];
    }
  });
}

// A content scene in Kyron's "Full Image" layout: its picture fills the whole
// frame and hides the template, so it moves to "Image Left" (the picture
// beside the presenter, on the template's page). The template's own pages
// stay full-frame.
export function coversTemplate(scene: { title: string | null; layout: string | null }): boolean {
  return scene.layout === FORMAT_PAGE_SETUP.scene_layout && !isFormatScene(scene.title);
}

// The setup a scene that covered the template moves to. A hidden presenter
// comes back, as on the course's other "Image Left" scenes.
export function besideTemplateSetup(scene: { avatarStyle: string | null }): Record<string, string> {
  return {
    scene_layout: "image_left",
    scene_image_fit: "contain",
    ...(scene.avatarStyle === null || scene.avatarStyle === "invisible" ? { avatar_style: "circular" } : {}),
  };
}

type Placeable = { type?: string | null };

function isLectureStyle(activity: Placeable): boolean {
  return LECTURE_STYLE_TYPES.has(activity.type ?? "");
}

// The opening page starts the course: in its first Introduction, or its first
// lecture-style activity when it has none (a course asked for as lectures and
// questions only). Activities in course order.
export function openingTarget<T extends Placeable>(activities: readonly T[]): T | null {
  return activities.find((activity) => activity.type === "introduction") ?? activities.find(isLectureStyle) ?? null;
}

// The closing page ends the course: in its last Conclusion, or its last
// lecture-style activity.
export function closingTarget<T extends Placeable>(activities: readonly T[]): T | null {
  const fromEnd = [...activities].reverse();

  return fromEnd.find((activity) => activity.type === "conclusion") ?? fromEnd.find(isLectureStyle) ?? null;
}

export type PageSetup = {
  layout: string | null;
  avatarStyle: string | null;
  imageFit: string | null;
  hasPicture: boolean;
};

// What a template page lacks: the standard setup, or its picture. An avatar
// style or fit Kyron does not report is not a reason to write.
export function pageRepairs(page: PageSetup): { setup: boolean; picture: boolean } {
  return {
    setup:
      page.layout !== FORMAT_PAGE_SETUP.scene_layout ||
      (page.avatarStyle !== null && page.avatarStyle !== FORMAT_PAGE_SETUP.avatar_style) ||
      (page.imageFit !== null && page.imageFit !== FORMAT_PAGE_SETUP.scene_image_fit),
    picture: !page.hasPicture,
  };
}

// The course uses the template's theme (Kyron's "custom background"), as the
// review copy names it.
export function isCustomBackground(review: Pick<KyronCourseReview, "presentation">): boolean {
  return review.presentation.some((item) => item.label === "Slide template" && item.value === "Custom background");
}

export type LayoutProblem = {
  activityId: string;
  activityName: string;
  sceneId: string;
  // "Scene N (title)", numbered as the review page shows the scenes.
  sceneLabel: string;
  layout: string;
  formatPage: FormatPage | null;
};

// Scenes in a layout the course's theme cannot draw. Needs the theme's
// layouts; without them nothing is known. A scene with no layout is left to
// the scene-setup check.
export function themeLayoutProblems(review: KyronCourseReview): LayoutProblem[] {
  const offered = new Set((review.themeLayouts ?? []).map((layout) => layout.name));

  if (offered.size === 0) {
    return [];
  }

  return review.activities.flatMap((activity) =>
    activity.scenes.flatMap((scene, index): LayoutProblem[] =>
      scene.layout && !offered.has(scene.layout)
        ? [
            {
              activityId: activity.id,
              activityName: activity.name,
              sceneId: scene.id,
              sceneLabel: sceneLabel(scene, index),
              layout: scene.layout,
              formatPage: scene.formatPage,
            },
          ]
        : [],
    ),
  );
}

export type TemplatePageProblem = {
  page: FormatPage;
  // missing; layout: not in the full-frame layout (QA's own setup, which the
  // template's theme draws); picture: without its picture.
  kind: "missing" | "layout" | "picture";
  layout: string | null;
  // The activity the page is in, or the one it belongs in when missing (null
  // when the course has no lecture-style activity).
  activityId: string | null;
  activityName: string | null;
  sceneId: string | null;
};

// With the template's theme, its opening and closing pages must be in the
// course, full-frame, with their picture. Needs no list of the theme's
// layouts: QA's own setup is known to draw.
export function templatePageProblems(review: KyronCourseReview): TemplatePageProblem[] {
  if (!isCustomBackground(review)) {
    return [];
  }

  return (["opening", "closing"] as const).flatMap((page): TemplatePageProblem[] => {
    const copies = review.activities.flatMap((activity) =>
      activity.scenes.filter((scene) => scene.formatPage === page).map((scene) => ({ activity, scene })),
    );

    if (copies.length === 0) {
      const target = (page === "opening" ? openingTarget : closingTarget)(reviewPlaceables(review.activities));

      return [
        {
          page,
          kind: "missing",
          layout: null,
          activityId: target?.activity.id ?? null,
          activityName: target?.activity.name ?? null,
          sceneId: null,
        },
      ];
    }

    return copies.flatMap(({ activity, scene }): TemplatePageProblem[] => {
      const where = { page, layout: scene.layout, activityId: activity.id, activityName: activity.name, sceneId: scene.id };

      return [
        ...(scene.layout === FORMAT_PAGE_SETUP.scene_layout ? [] : [{ ...where, kind: "layout" as const }]),
        ...(scene.media.hasPicture ? [] : [{ ...where, kind: "picture" as const }]),
      ];
    });
  });
}

// Problems the template step does not handle: scenes in a layout the theme
// cannot draw, except the template's own pages while the course has the
// template's theme (those are template page problems). Under another theme
// QA leaves the pages alone, so they are judged like any scene.
export function sceneLayoutProblems(review: KyronCourseReview): LayoutProblem[] {
  const template = isCustomBackground(review);

  return themeLayoutProblems(review).filter((problem) => !template || problem.formatPage === null);
}

// What must hold before a render is sent: no scene in a layout the theme
// cannot draw, and the template's pages in their full-frame layout with their
// picture (QA repairs them just before, when it may write). A missing page
// does not stop the render: the course was approved without it.
export function renderBlockers(review: KyronCourseReview, { qaMayRepair = true }: { qaMayRepair?: boolean } = {}): string[] {
  const choices = review.themeLayouts?.length ? ` This theme offers: ${layoutChoices(review.themeLayouts)}.` : "";
  const layouts = sceneLayoutProblems(review).map((problem) => {
    const scene = problem.formatPage ? `The template's ${problem.formatPage} page` : problem.sceneLabel;

    return `${scene} in "${problem.activityName}" uses the layout "${layoutLabel(problem.layout)}", which this course's theme cannot draw, so Kyron would fail to render that video. Change its layout in Kyron Studio, then run QA again.${choices}`;
  });
  const repairAdvice = qaMayRepair
    ? "QA could not repair it. Run QA again."
    : "QA may not change this Kyron draft, so it could not repair it. Switch the page to Full Image with its picture in Kyron Studio, or give QA write access again, then run QA again.";
  const pages = new Map<string, { activityName: string | null; page: FormatPage; what: string[] }>();

  for (const problem of templatePageProblems(review)) {
    if (problem.kind === "missing" || !problem.sceneId) {
      continue;
    }

    const entry = pages.get(problem.sceneId) ?? { activityName: problem.activityName, page: problem.page, what: [] };

    entry.what.push(
      problem.kind === "layout"
        ? problem.layout
          ? `is in the "${layoutLabel(problem.layout)}" layout instead of Full Image`
          : "has no layout"
        : "has no picture",
    );
    pages.set(problem.sceneId, entry);
  }

  return [
    ...layouts,
    ...[...pages.values()].map(
      (entry) => `The template's ${entry.page} page in "${entry.activityName}" ${entry.what.join(" and ")}, and ${repairAdvice}`,
    ),
  ];
}

// "Scene N (title)", numbered as the review page shows the scenes.
function sceneLabel(scene: Pick<KyronReviewScene, "title">, index: number): string {
  return `Scene ${index + 1}${scene.title ? ` (${scene.title})` : ""}`;
}

function reviewPlaceables(activities: readonly KyronReviewActivity[]): Array<{ type: string; activity: KyronReviewActivity }> {
  return activities.map((activity) => ({ type: activity.kyronType, activity }));
}
