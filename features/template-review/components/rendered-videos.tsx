"use client";

import { LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InlineNotice } from "@/components/ui/inline-notice";
import { renderedCaptionsUrl, renderedVideoUrl } from "@/features/qa/api";
import { DownloadVideos } from "@/features/template-review/components/download-videos";
import { pictureAttemptUrl } from "@/features/template-review/course-review-model";
import { useRenderedVideos } from "@/features/template-review/hooks/use-rendered-videos";
import {
  captionLabel,
  formatVideoLength,
  type RenderView,
  renderNotice,
  VIDEO_STATUS_LABELS,
  type VideoItem,
  videosSummary,
  videoTopics,
} from "@/features/template-review/render-view";
import { assetAnchor } from "@/features/template-review/report";
import { courseName, videoZipPlan } from "@/features/template-review/video-download";
import type { KyronCourseReview } from "@/types/api";

// Step 5 once Kyron's render is over: the course's rendered videos by topic,
// in course order, each with its state in Kyron. The videos stream through
// the app's own routes (Kyron's links stay on the server), and each player
// loads only once it scrolls near, so a long course does not load every video.
// "Download all videos" saves the rendered ones, with captions, as one ZIP.
export function RenderedVideos({
  review,
  runId,
  view,
}: {
  review: KyronCourseReview;
  runId: string;
  view: Extract<RenderView, { kind: "videos" }>;
}) {
  const { retry, state } = useRenderedVideos(runId, `${view.render.render}:${view.render.status}`);
  const notice = renderNotice(view);
  const topics = state.status === "ready" ? videoTopics(review, state.videos) : [];
  const zipPlan = videoZipPlan(courseName(review), topics);

  return (
    <section aria-labelledby="rendered-videos-heading" className="grid gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-medium" id="rendered-videos-heading">
          Rendered videos
        </h2>
        {state.status === "ready" ? <span className="text-sm text-muted-foreground">{videosSummary(state.videos)}</span> : null}
      </div>
      {notice ? <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice> : null}
      {zipPlan.videos.length > 0 ? (
        <DownloadVideos
          checkingNarration={view.checkingNarration}
          key={view.render.render}
          plan={zipPlan}
          render={view.render.render}
          runId={runId}
        />
      ) : null}
      {state.status === "loading" ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
          Loading the videos from Kyron…
        </p>
      ) : state.status === "error" ? (
        <InlineNotice
          actions={
            <Button onClick={retry} size="sm" type="button" variant="outline">
              <RefreshCw aria-hidden="true" />
              Try again
            </Button>
          }
          tone="error"
        >
          {state.message}
        </InlineNotice>
      ) : topics.length === 0 ? (
        <p className="text-sm text-muted-foreground">The course you approved has no narrated videos.</p>
      ) : (
        topics.map((topic) => (
          <Card key={topic.key}>
            <CardHeader>
              <CardTitle>
                {topic.position !== null ? `${topic.position}. ` : ""}
                {topic.title}
              </CardTitle>
              <CardDescription>
                {topic.items.length} video{topic.items.length === 1 ? "" : "s"}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              {topic.items.map((item) => (
                <VideoBlock item={item} key={item.anchor} render={view.render.render} runId={runId} />
              ))}
            </CardContent>
          </Card>
        ))
      )}
    </section>
  );
}

function VideoBlock({ item, render, runId }: { item: VideoItem; render: number; runId: string }) {
  const { asset, video } = item;
  const status = VIDEO_STATUS_LABELS[video.status];
  const length = formatVideoLength(video.durationSeconds);
  const title = `${asset.activity.name || `Activity ${asset.activity.id}`}${item.showPart ? ` · ${item.partLabel}` : ""}`;

  return (
    <article className="grid scroll-mt-24 gap-3 rounded-lg border border-border/80 p-4" id={item.anchor}>
      <header className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{asset.kindLabel}</Badge>
        <h3 className="text-sm font-medium">{title}</h3>
        {length ? <span className="text-xs text-muted-foreground">{length}</span> : null}
        <Badge variant={status.variant}>{status.label}</Badge>
      </header>
      {video.status === "ready" ? (
        <VideoPlayer
          captions={video.captionLanguages.map((language) => ({
            language,
            src: renderedCaptionsUrl(runId, video.activityId, video.part, render, language),
          }))}
          label={title}
          src={renderedVideoUrl(runId, video.activityId, video.part, render)}
        />
      ) : video.status === "rendering" ? (
        <p className="text-sm text-muted-foreground">
          Kyron is still rendering this video. It shows here once Kyron has it: this page looks again after a minute,
          then every few minutes, and when you come back to this tab.
        </p>
      ) : null}
      <a className="w-fit text-xs font-medium text-primary underline-offset-4 hover:underline" href={`#${assetAnchor(asset.activity.id)}`}>
        Its content and scenes
      </a>
    </article>
  );
}

type Caption = { language: string; src: string };

// A player that is put in only once its box scrolls near the screen, then
// loads just the video's start (its length and first frame) until played.
function VideoPlayer({ captions, label, src }: { captions: Caption[]; label: string; src: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const box = boxRef.current;

    if (!box || near || typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "300px 0px" },
    );

    observer.observe(box);

    return () => observer.disconnect();
  }, [near]);

  return (
    <div className="relative aspect-video w-full max-w-3xl overflow-hidden rounded-md border border-border/80 bg-muted/60" ref={boxRef}>
      {failed ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center">
          <span className="text-xs text-destructive">The video could not be loaded.</span>
          <Button
            onClick={() => {
              setAttempt((current) => current + 1);
              setFailed(false);
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" />
            Try again
          </Button>
        </div>
      ) : near ? (
        <video
          aria-label={label}
          className="size-full bg-black"
          controls
          // The player's own download is one long request, which the app's
          // time limit could cut off for a long video; "Download all videos"
          // downloads in short pieces instead.
          controlsList="nodownload"
          // A new address on "Try again", so the browser asks the server again.
          key={attempt}
          onError={() => setFailed(true)}
          playsInline
          preload="metadata"
          src={pictureAttemptUrl(src, attempt)}
        >
          {captions.map((caption) => (
            <track
              key={caption.language}
              kind="captions"
              label={captionLabel(caption.language)}
              src={caption.src}
              srcLang={caption.language}
            />
          ))}
        </video>
      ) : (
        <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
          The video loads as you scroll to it.
        </span>
      )}
    </div>
  );
}
