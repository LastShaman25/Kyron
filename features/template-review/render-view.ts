import { type ReviewAsset, reviewTopics } from "@/features/template-review/course-review-model";
import { type FinishedRender, finishedRender } from "@/lib/rendered-videos";
import type { KyronCourseReview, QaRenderedVideo, QaRenderedVideoStatus, QaRunDetailResponse } from "@/types/api";

// What the course page (step 5, "Render video") shows once the course is
// approved, worked out without React so it can be tested: the approved
// content while Kyron renders, then the rendered videos with the content
// folded away below them.

// course: the approved content, as before the render (also while a render
// or re-render runs, and when a render request failed); videos: the render
// is over, so its videos are shown.
export type RenderView =
  | { kind: "course" }
  | {
      kind: "videos";
      render: FinishedRender;
      // QA is still checking the videos' narration against the approved
      // script (and may fix it and render once more).
      checkingNarration: boolean;
      // QA changed the course after this render (a narration fix) and no
      // render followed: the videos do not show that change.
      oldNarration: boolean;
    };

export function renderView(detail: Pick<QaRunDetailResponse, "run" | "pendingStepCount">): RenderView {
  const render = finishedRender(detail.run);

  if (!render) {
    return { kind: "course" };
  }

  const runSnapshot = detail.run.snapshotId ?? null;

  return {
    kind: "videos",
    render,
    checkingNarration: render.status === "done" && detail.pendingStepCount > 0,
    // Compared with the copy this render was made from, so a re-render that
    // has the fix is never taken for one without it.
    oldNarration:
      detail.pendingStepCount === 0 && render.snapshotId !== null && runSnapshot !== null && runSnapshot !== render.snapshotId,
  };
}

// The page title: "Videos: …" once the videos are shown, "Check: …" before.
export function reviewPageTitle(name: string, view: RenderView): string {
  return `${view.kind === "videos" ? "Videos" : "Check"}: ${name || "Untitled draft"}`;
}

// While the run renders a second time, after QA fixed the narration: the
// earlier videos are hidden, since they still say the old narration.
export function reRendering(detail: Pick<QaRunDetailResponse, "run" | "pendingStepCount">): boolean {
  const step = detail.run.currentStep ?? null;

  return (
    detail.pendingStepCount > 0 &&
    (detail.run.videoRequests ?? 0) >= 1 &&
    (step === "video_poll" ? (detail.run.videoRequests ?? 0) >= 2 : step === "video_request")
  );
}

export type VideoItem = {
  video: QaRenderedVideo;
  asset: ReviewAsset;
  // "Lecture video", "Question video", as the content names the part.
  partLabel: string;
  // Shown with the part label when the asset has more than one video.
  showPart: boolean;
  anchor: string;
};

export type VideoTopic = {
  key: string;
  title: string;
  position: number | null;
  items: VideoItem[];
};

// The videos grouped by topic in course order, each with its asset. Topics
// without a video are left out; a video whose asset is not in the course copy
// is too (the list comes from that copy, so there is none).
export function videoTopics(review: KyronCourseReview, videos: QaRenderedVideo[]): VideoTopic[] {
  return reviewTopics(review).flatMap((topic) => {
    const items = topic.assets.flatMap((asset) => {
      const own = videos.filter((video) => video.activityId === asset.activity.id);

      return own.map((video) => ({
        video,
        asset,
        partLabel: partLabel(asset, video.part),
        showPart: own.length > 1,
        anchor: videoAnchor(video.activityId, video.part),
      }));
    });

    return items.length > 0
      ? [{ key: topic.key, title: topic.title, position: topic.section?.position ?? null, items }]
      : [];
  });
}

function partLabel(asset: ReviewAsset, part: string): string {
  return asset.activity.scenes.find((scene) => scene.part === part)?.partLabel ?? "Video";
}

export function videoAnchor(activityId: string, part: string): string {
  return `video-${`${activityId}-${part}`.replace(/[^A-Za-z0-9_-]+/g, "-")}`;
}

export const VIDEO_STATUS_LABELS: Record<
  QaRenderedVideoStatus,
  { label: string; variant: "success" | "destructive" | "info" | "warning" }
> = {
  ready: { label: "Rendered", variant: "success" },
  failed: { label: "Kyron could not render this video", variant: "destructive" },
  rendering: { label: "Still rendering in Kyron", variant: "info" },
  missing: { label: "Not rendered", variant: "warning" },
};

// "1:05", "12:00", "1:02:03"; null without a length.
export function formatVideoLength(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");

  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

// "12 videos, all rendered" or "12 videos: 10 rendered, 2 not rendered".
export function videosSummary(videos: QaRenderedVideo[]): string {
  const count = `${videos.length} video${videos.length === 1 ? "" : "s"}`;
  const ready = videos.filter((video) => video.status === "ready").length;
  const rendering = videos.filter((video) => video.status === "rendering").length;
  const notRendered = videos.length - ready - rendering;

  if (videos.length === 0) {
    return "No narrated videos";
  }

  if (ready === videos.length) {
    return `${count}, all rendered`;
  }

  return `${count}: ${[
    `${ready} rendered`,
    ...(rendering > 0 ? [`${rendering} still rendering`] : []),
    ...(notRendered > 0 ? [`${notRendered} not rendered`] : []),
  ].join(", ")}`;
}

// What the videos block says about the render above the videos; null when
// every video rendered and QA is done with them.
export function renderNotice(view: Extract<RenderView, { kind: "videos" }>): { tone: "info" | "warning"; text: string } | null {
  if (view.checkingNarration) {
    return {
      tone: "info",
      text: "QA is checking each video's narration against the script you approved. If it differs, QA fixes the script and Kyron renders the videos once more.",
    };
  }

  if (view.oldNarration) {
    return {
      tone: "warning",
      text: "QA changed the course after these videos were rendered (for example a narration fix), and they were not rendered again, so they do not show that change. The approval card says why.",
    };
  }

  switch (view.render.status) {
    case "failed":
      return {
        tone: "warning",
        text: "Kyron could not render every video. The ones it rendered are below; the others are marked. The approval card says why.",
      };
    case "unfinished":
      return {
        tone: "warning",
        text: "The render did not finish while QA was checking it. The videos below are what Kyron has now.",
      };
    default:
      return null;
  }
}

// "English" for "en"; the code itself when the browser cannot name it.
export function captionLabel(language: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}
