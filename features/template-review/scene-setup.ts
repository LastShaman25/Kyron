// How Kyron set a scene up, in words: shared by the course content on the
// "Check content & scenes" page and by its fallback scene list.

export const LAYOUT_LABELS: Record<string, string> = {
  // Kyron's layouts today, as Kyron Studio names them (Dec 2026).
  image_full: "Full Image",
  image_left: "Image Left",
  text_left: "Text Left",
  text_center: "Centered Text",
  text_bottom: "Text Bottom",
  // Older layouts, still on courses made before.
  intro: "Title",
  image_info: "Picture and text",
  full_bleed_image: "Full picture",
  big_point__question: "Big point",
  text_info: "Text",
};

export type SceneSetup = {
  // undefined: read before QA kept the scene setup, so there is nothing to say.
  layout: string | null | undefined;
  avatarStyle?: string | null;
  hasPicture?: boolean;
  imageFit?: string | null;
  generationFailed?: boolean;
};

// "Layout: Full picture · Avatar: hidden · Picture: yes, cover"
export function sceneSetupLine(setup: SceneSetup): string | null {
  if (setup.layout === undefined) {
    return null;
  }

  const picture = setup.hasPicture ? `yes${setup.imageFit ? `, ${readable(setup.imageFit)}` : ""}` : "no";

  return [
    `Layout: ${setup.layout ? (LAYOUT_LABELS[setup.layout] ?? readable(setup.layout)) : "none"}`,
    setup.avatarStyle ? `Avatar: ${setup.avatarStyle === "invisible" ? "hidden" : readable(setup.avatarStyle)}` : null,
    `Picture: ${picture}`,
    setup.generationFailed ? "Kyron could not generate this scene" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function readable(value: string): string {
  return value.replace(/_+/g, " ");
}
