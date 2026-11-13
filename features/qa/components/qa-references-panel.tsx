"use client";

import { useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { QaReference } from "@/types/api";

// The workspace sources QA checked the course against: their titles, with
// each text shown only when opened (sources can be long).
export function QaReferencesPanel({ references }: { references: QaReference[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>References</CardTitle>
        <CardDescription>
          {references.length === 0
            ? "QA had no workspace sources to check this content against."
            : `The ${references.length} workspace source(s) QA checked this content against.`}
        </CardDescription>
      </CardHeader>
      {references.length > 0 ? (
        <CardContent className="grid gap-2">
          {references.map((reference, index) => (
            <ReferenceRow index={index} key={`${index}-${reference.title}`} reference={reference} />
          ))}
        </CardContent>
      ) : null}
    </Card>
  );
}

function ReferenceRow({ index, reference }: { index: number; reference: QaReference }) {
  const [open, setOpen] = useState(false);
  const title = reference.title.trim() || `Reference ${index + 1}`;

  return (
    <details
      className="rounded-lg border border-border/80 px-3 py-2 text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {title} <span className="font-normal text-muted-foreground">· {wordCount(reference.text).toLocaleString()} words</span>
      </summary>
      {open ? (
        <div
          aria-label={`Text of ${title}`}
          className="mt-2 max-h-96 overflow-auto rounded-md bg-muted/40 p-3 leading-relaxed whitespace-pre-wrap break-words"
          role="region"
          tabIndex={0}
        >
          {reference.text}
        </div>
      ) : null}
    </details>
  );
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
