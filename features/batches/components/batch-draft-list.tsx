"use client";

import {
  CircleCheck,
  FileText,
  LoaderCircle,
  PencilLine,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ElapsedTime } from "@/components/ui/elapsed-time";
import type {
  BatchDraftItem,
  BatchDraftStatus,
} from "@/features/batches/types";
import { batchItemDetailsHref } from "@/features/drafts/shared/links";

type BatchDraftListProps = {
  // A generation queue is running: row actions wait for it.
  busy: boolean;
  items: BatchDraftItem[];
  selectedIds: string[];
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
  onSelectionChange: (id: string, selected: boolean) => void;
  onSelectReady: (selected: boolean) => void;
  // When each running row's work began, for rows with a known start: Kyron
  // building a draft, or the server generating a setup.
  runningSince?: Record<string, string>;
};

export function BatchDraftList({
  busy,
  items,
  selectedIds,
  onEdit,
  onRemove,
  onRetry,
  onSelectionChange,
  onSelectReady,
  runningSince = {},
}: BatchDraftListProps) {
  if (items.length === 0) {
    return (
      <div className="grid min-h-52 place-items-center px-5 py-10 text-center">
        <div>
          <FileText
            aria-hidden="true"
            className="mx-auto size-7 text-muted-foreground"
          />
          <h3 className="mt-3 text-sm font-bold">No files in this view</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose another status filter to see the remaining workspaces.
          </p>
        </div>
      </div>
    );
  }

  const readyIds = items
    .filter((item) => item.status === "ready")
    .map((item) => item.id);
  const allReadySelected =
    readyIds.length > 0 && readyIds.every((id) => selectedIds.includes(id));

  return (
    <>
      <div className="divide-y divide-border md:hidden">
        {items.map((item) => (
          <MobileBatchItem
            busy={busy}
            item={item}
            key={item.id}
            onEdit={onEdit}
            onRemove={onRemove}
            onRetry={onRetry}
            onSelectionChange={onSelectionChange}
            runningSince={runningSince[item.id] ?? null}
            selected={selectedIds.includes(item.id)}
          />
        ))}
      </div>

      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[900px] border-collapse text-left">
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th className="w-12 px-5 py-3 font-semibold">
                <input
                  aria-label="Select all ready drafts"
                  checked={allReadySelected}
                  className="size-4 accent-primary"
                  disabled={readyIds.length === 0}
                  onChange={(event) => onSelectReady(event.target.checked)}
                  type="checkbox"
                />
              </th>
              <th className="py-3 pr-4 font-semibold">Source file</th>
              <th className="py-3 pr-4 font-semibold">Suggested course</th>
              <th className="py-3 pr-4 font-semibold">Type</th>
              <th className="py-3 pr-4 font-semibold">Status</th>
              <th className="px-5 py-3 text-right font-semibold">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {items.map((item) => (
              <DesktopBatchItem
                busy={busy}
                item={item}
                key={item.id}
                onEdit={onEdit}
                onRemove={onRemove}
                onRetry={onRetry}
                onSelectionChange={onSelectionChange}
                runningSince={runningSince[item.id] ?? null}
                selected={selectedIds.includes(item.id)}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function DesktopBatchItem({
  busy,
  item,
  runningSince,
  selected,
  onEdit,
  onRemove,
  onRetry,
  onSelectionChange,
}: BatchItemProps) {
  return (
    <tr className="align-middle hover:bg-muted/35">
      <td className="px-5 py-4">
        <SelectionCheckbox
          item={item}
          onChange={onSelectionChange}
          selected={selected}
        />
      </td>
      <td className="max-w-60 py-4 pr-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">
            <FileText aria-hidden="true" className="size-4" />
          </span>
          <div className="min-w-0">
            <p
              className="truncate text-sm font-semibold"
              title={sourceFileName(item)}
            >
              {sourceFileName(item)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {sourceFileDescription(item)}
            </p>
          </div>
        </div>
      </td>
      <td className="max-w-64 py-4 pr-4">
        <p className="truncate text-sm font-medium" title={item.setup.name}>
          {item.setup.name || "Course setup not generated"}
        </p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {item.setup.audience || "Audience not confirmed"}
        </p>
      </td>
      <td className="py-4 pr-4 text-sm capitalize">
        <p>{item.setup.assetType}</p>
        <p className="mt-0.5 text-xs normal-case text-muted-foreground">
          {attachmentLabel(item)}
        </p>
      </td>
      <td className="py-4 pr-4">
        <StatusBadge status={item.status} />
        <RunningFor since={runningSince} />
        <p className="mt-1 max-w-52 text-xs text-muted-foreground">
          {item.statusMessage}
        </p>
      </td>
      <td className="px-5 py-4">
        <ItemActions
          busy={busy}
          item={item}
          onEdit={onEdit}
          onRemove={onRemove}
          onRetry={onRetry}
        />
      </td>
    </tr>
  );
}

function MobileBatchItem(props: BatchItemProps) {
  const {
    busy,
    item,
    runningSince,
    selected,
    onEdit,
    onRemove,
    onRetry,
    onSelectionChange,
  } = props;

  return (
    <article className="grid gap-4 px-5 py-5">
      <div className="flex items-start gap-3">
        <SelectionCheckbox
          item={item}
          onChange={onSelectionChange}
          selected={selected}
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {sourceFileName(item)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {sourceFileDescription(item)} · {attachmentLabel(item)}
          </p>
        </div>
        <div className="grid justify-items-end">
          <StatusBadge status={item.status} />
          <RunningFor since={runningSince} />
        </div>
      </div>
      <div>
        <p className="text-sm font-medium">
          {item.setup.name || "Course setup not generated"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {item.statusMessage}
        </p>
      </div>
      <ItemActions
        busy={busy}
        item={item}
        onEdit={onEdit}
        onRemove={onRemove}
        onRetry={onRetry}
      />
    </article>
  );
}

type BatchItemProps = {
  busy: boolean;
  item: BatchDraftItem;
  runningSince: string | null;
  selected: boolean;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
  onSelectionChange: (id: string, selected: boolean) => void;
};

function SelectionCheckbox({
  item,
  selected,
  onChange,
}: Pick<BatchItemProps, "item" | "selected"> & {
  onChange: BatchItemProps["onSelectionChange"];
}) {
  const selectable = item.status === "ready";

  return (
    <input
      aria-label={`Select ${item.setup.name || sourceFileName(item)}`}
      checked={selectable && selected}
      className="mt-0.5 size-4 shrink-0 accent-primary"
      disabled={!selectable}
      onChange={(event) => onChange(item.id, event.target.checked)}
      type="checkbox"
    />
  );
}

function ItemActions({
  busy,
  item,
  onEdit,
  onRemove,
  onRetry,
}: Pick<BatchItemProps, "busy" | "item" | "onEdit" | "onRemove" | "onRetry">) {
  const canEdit = item.status === "ready";
  const canRetry = item.status === "setup_error";
  const canViewDetails = [
    "submitting",
    "generating",
    "complete",
    "kyron_error",
  ].includes(item.status);
  const canRemove = [
    "setup_pending",
    "setup_error",
    "ready",
  ].includes(item.status);

  return (
    <div className="flex justify-end gap-2">
      {canRetry ? (
        <Button
          disabled={busy}
          onClick={() => onRetry(item.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCw aria-hidden="true" />
          Retry
        </Button>
      ) : null}
      {canEdit ? (
        <Button
          onClick={() => onEdit(item.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          <PencilLine aria-hidden="true" />
          Review
        </Button>
      ) : null}
      {canViewDetails ? (
        <Link
          className="inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-muted"
          href={batchItemDetailsHref(item)}
        >
          View details
        </Link>
      ) : null}
      {canRemove ? (
        <Button
          aria-label={`Remove ${sourceFileName(item)}`}
          disabled={busy}
          onClick={() => onRemove(item.id)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <Trash2 aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

// "for 3m 12s" under a running row's status, ticking.
function RunningFor({ since }: { since: string | null }) {
  return since ? (
    <p className="mt-1 text-xs text-muted-foreground">
      for <ElapsedTime since={since} />
    </p>
  ) : null;
}

export function StatusBadge({ status }: { status: BatchDraftStatus }) {
  const config = STATUS_CONFIG[status];
  const Icon = config.icon;

  return (
    <Badge variant={config.variant}>
      <Icon
        aria-hidden="true"
        className={config.spin ? "animate-spin" : undefined}
      />
      {config.label}
    </Badge>
  );
}

const STATUS_CONFIG = {
  setup_pending: {
    icon: FileText,
    label: "Queued",
    spin: false,
    variant: "neutral",
  },
  setup_generating: {
    icon: LoaderCircle,
    label: "Generating setup",
    spin: true,
    variant: "info",
  },
  setup_error: {
    icon: TriangleAlert,
    label: "Setup failed",
    spin: false,
    variant: "destructive",
  },
  ready: {
    icon: CircleCheck,
    label: "Ready",
    spin: false,
    variant: "success",
  },
  submitting: {
    icon: CircleCheck,
    label: "Submitted",
    spin: false,
    variant: "info",
  },
  generating: {
    icon: LoaderCircle,
    label: "Generating in Kyron",
    spin: true,
    variant: "info",
  },
  complete: {
    icon: CircleCheck,
    label: "Complete",
    spin: false,
    variant: "success",
  },
  kyron_error: {
    icon: TriangleAlert,
    label: "Needs attention",
    spin: false,
    variant: "warning",
  },
} satisfies Record<
  BatchDraftStatus,
  {
    icon: typeof CircleCheck;
    label: string;
    spin: boolean;
    variant: "neutral" | "info" | "success" | "warning" | "destructive";
  }
>;

function formatFileSize(bytes: number): string {
  if (bytes < 1_000_000) {
    return `${Math.max(1, Math.round(bytes / 1_000))} KB`;
  }

  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function attachmentLabel(item: BatchDraftItem): string {
  if (!item.sourceFile) {
    return "Source unavailable";
  }

  if (item.sourceFile.type === "docx") {
    return "AI only";
  }

  return item.attachToKyron ? "Attachment selected" : "No attachment";
}

function sourceFileName(item: BatchDraftItem): string {
  return item.sourceFile?.name ?? "Source file deleted";
}

function sourceFileDescription(item: BatchDraftItem): string {
  if (!item.sourceFile) {
    return "No longer in Source Library";
  }

  return `${item.sourceFile.type.toUpperCase()} · ${formatFileSize(item.sourceFile.size)}`;
}
