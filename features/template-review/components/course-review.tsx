import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AnswerOptions, ExtraLists } from "@/features/kyron-content/components/activity-card";
import { formatBackgroundUrl, scenePictureUrl } from "@/features/qa/api";
import { PictureToggle } from "@/features/template-review/components/picture-toggle";
import {
  formatPageLabel,
  misconceptionTarget,
  presentationLabel,
  type ReviewAsset,
  type ReviewTopic,
  reviewTopics,
  sceneParts,
  showsFormatBackground,
  videoFormatLine,
} from "@/features/template-review/course-review-model";
import { sceneSetupLine } from "@/features/template-review/scene-setup";
import { type KyronCourseReview, type KyronReviewScene, type QaVideoFormatResult, VIDEO_FORMAT_LABELS } from "@/types/api";

// The course as the person approves it (step 4, "Check content & scenes"):
// the lesson, its presentation and video format, each topic with every
// asset's full contents and scenes, the vocabulary and the lesson's
// misconceptions. It is QA's copy of Kyron after its fixes, so nobody needs to
// open Kyron to check it; it holds no Kyron links. Pictures load only on a
// click, through the app's own routes.
export function CourseReview({
  review,
  runId,
  videoFormat,
}: {
  review: KyronCourseReview;
  runId: string;
  videoFormat: QaVideoFormatResult | null;
}) {
  const topics = reviewTopics(review);
  const formatLine = videoFormatLine(review, videoFormat);
  const formatName = videoFormat ? (VIDEO_FORMAT_LABELS[videoFormat.format] ?? videoFormat.format) : null;

  return (
    <div className="grid gap-4">
      <Block title="Course">
        <dl className="grid gap-4 md:grid-cols-2">
          {review.lessonFields.map((field) => (
            <div className="grid content-start gap-1" key={field.label}>
              <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
              <dd className={field.value ? "text-sm leading-relaxed whitespace-pre-wrap" : "text-sm text-muted-foreground"}>
                {field.value ?? "(empty)"}
              </dd>
            </div>
          ))}
        </dl>
      </Block>

      <Block title="Presentation">
        {review.presentation.length === 0 && !formatLine ? (
          <p className="text-sm text-muted-foreground">Kyron returned no presentation settings.</p>
        ) : (
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {formatLine ? (
              <div className="grid gap-0.5 sm:col-span-2 lg:col-span-3">
                <dt className="text-xs text-muted-foreground">Video format</dt>
                <dd className="grid gap-2">
                  <span>{formatLine}</span>
                  {showsFormatBackground(review, videoFormat) ? (
                    <PictureToggle
                      alt={`${formatName ?? "Video format"} template background page`}
                      label="Show background"
                      src={formatBackgroundUrl(runId)}
                    />
                  ) : null}
                </dd>
              </div>
            ) : null}
            {review.presentation.map((item) => (
              <div className="grid gap-0.5" key={item.label}>
                <dt className="text-xs text-muted-foreground">{presentationLabel(item.label)}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </Block>

      <section className="grid gap-4">
        <h2 className="text-base font-medium">Assets by topic</h2>
        {topics.length === 0 ? <p className="text-sm text-muted-foreground">The course has no topics or assets yet.</p> : null}
        {topics.map((topic) => (
          <TopicCard key={topic.key} runId={runId} topic={topic} videoFormat={videoFormat} />
        ))}
      </section>

      <Block title={`Vocabulary (${review.vocabulary.length})`}>
        {review.vocabulary.length === 0 ? (
          <p className="text-sm text-muted-foreground">The course has no vocabulary.</p>
        ) : (
          <dl className="grid gap-3 text-sm">
            {review.vocabulary.map((entry) => (
              <div className="grid gap-1 md:grid-cols-[minmax(10rem,16rem)_1fr] md:gap-4" key={entry.id}>
                <dt className="font-medium">{entry.term}</dt>
                <dd className={entry.definition ? "leading-relaxed" : "text-muted-foreground"}>
                  {entry.definition ?? "(no definition)"}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Block>

      <Block title={`Lesson misconceptions (${review.misconceptions.length})`}>
        {review.misconceptions.length === 0 ? (
          <p className="text-sm text-muted-foreground">The course lists no lesson misconceptions.</p>
        ) : (
          <ul className="grid gap-2 text-sm">
            {review.misconceptions.map((item, index) => {
              const target = misconceptionTarget(item, review);

              return (
                <li className="grid gap-0.5" key={`${item.name}-${index}`}>
                  <span className="font-medium">{item.name}</span>
                  {item.description || target ? (
                    <span className="text-muted-foreground">
                      {[item.description, target].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Block>
    </div>
  );
}

function Block({ children, title }: { children: ReactNode; title: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function TopicCard({
  runId,
  topic,
  videoFormat,
}: {
  runId: string;
  topic: ReviewTopic;
  videoFormat: QaVideoFormatResult | null;
}) {
  const section = topic.section;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {section ? `${section.position}. ` : ""}
          {topic.title}
        </CardTitle>
        <CardDescription>
          {topic.assets.length} asset{topic.assets.length === 1 ? "" : "s"}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {section ? (
          <div className="grid gap-3 text-sm md:grid-cols-3">
            <TextList items={section.objectives} label="Learning objectives" />
            <TextList items={section.understandings} label="Enduring understandings" />
            <TextList items={section.essentialQuestions} label="Essential questions" />
          </div>
        ) : null}
        {topic.assets.map((asset) => (
          <AssetBlock asset={asset} key={asset.activity.id} runId={runId} videoFormat={videoFormat} />
        ))}
      </CardContent>
    </Card>
  );
}

function AssetBlock({
  asset,
  runId,
  videoFormat,
}: {
  asset: ReviewAsset;
  runId: string;
  videoFormat: QaVideoFormatResult | null;
}) {
  const activity = asset.activity;
  const parts = sceneParts(activity.scenes);
  const empty =
    !activity.script &&
    parts.length === 0 &&
    !activity.question &&
    activity.options.length === 0 &&
    activity.modelAnswers.length === 0 &&
    activity.questionBank.length === 0 &&
    activity.knowledge.length === 0;

  return (
    <article className="grid scroll-mt-24 gap-3 rounded-lg border border-border/80 p-4" id={asset.anchor}>
      <header className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{asset.kindLabel}</Badge>
        <h3 className="text-sm font-medium">{activity.name || `Activity ${activity.id}`}</h3>
        <span className="text-xs text-muted-foreground">{activity.typeLabel}</span>
      </header>
      {activity.script ? <TextField label="Script" value={activity.script} /> : null}
      {parts.map((part) => (
        <section className="grid gap-2" key={part.part}>
          <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{part.label}</h4>
          <ol className="grid gap-2">
            {part.scenes.map((scene, index) => (
              <li key={scene.id}>
                <SceneBlock
                  number={index + 1}
                  pictureUrl={scene.media.hasPicture ? scenePictureUrl(runId, activity.id, scene.id) : null}
                  scene={scene}
                  videoFormat={videoFormat}
                />
              </li>
            ))}
          </ol>
        </section>
      ))}
      {activity.question ? <TextField label="Question" value={activity.question} /> : null}
      <AnswerOptions activity={activity} />
      {activity.explanation ? <TextField label="Explanation" value={activity.explanation} /> : null}
      {activity.modelAnswer ? <TextField label="Model answer" value={activity.modelAnswer} /> : null}
      <ExtraLists activity={activity} showAccess={false} />
      {empty ? <p className="text-sm text-muted-foreground">Kyron returned no content for this asset.</p> : null}
    </article>
  );
}

function SceneBlock({
  number,
  pictureUrl,
  scene,
  videoFormat,
}: {
  number: number;
  // Set when the scene has a picture in Kyron.
  pictureUrl: string | null;
  scene: KyronReviewScene;
  videoFormat: QaVideoFormatResult | null;
}) {
  const setup = sceneSetupLine({
    layout: scene.layout,
    avatarStyle: scene.avatarStyle,
    hasPicture: scene.media.hasPicture,
    imageFit: scene.imageFit,
    generationFailed: scene.media.generationFailed,
  });

  return (
    <div className="grid gap-1 rounded-md bg-muted/40 p-3 text-sm">
      <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <span>
          Scene {number}
          {scene.title ? ` · ${scene.title}` : ""}
        </span>
        {scene.formatPage ? <Badge variant="info">{formatPageLabel(scene.formatPage, videoFormat)}</Badge> : null}
      </p>
      {setup ? <p className="text-xs text-muted-foreground">{setup}</p> : null}
      {scene.onScreenText ? (
        <p className="whitespace-pre-wrap">
          <span className="text-xs font-medium text-muted-foreground">On screen: </span>
          {scene.onScreenText}
        </p>
      ) : null}
      {scene.narration ? (
        <p className="leading-relaxed whitespace-pre-wrap">
          <span className="text-xs font-medium text-muted-foreground">Narration: </span>
          {scene.narration}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">No narration.</p>
      )}
      {pictureUrl ? (
        <PictureToggle
          alt={scene.title ?? `Scene ${number} picture`}
          label="Show picture"
          src={pictureUrl}
        />
      ) : null}
    </div>
  );
}

function TextField({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-1 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <p className="leading-relaxed whitespace-pre-wrap">{value}</p>
    </div>
  );
}

function TextList({ items, label }: { items: string[]; label: string }) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="grid content-start gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <ul className="grid list-disc gap-1 pl-5">
        {items.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
