"use client";

import { KeyRound } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { InlineNotice } from "@/components/ui/inline-notice";
import { DISABLED_CODE_NOTE, invitationText, isLocalAddress } from "@/features/accounts/account-helpers";
import type { AccountCodeResponse } from "@/types/api";

// Shows a new code once. Done removes it from the page; only its hash is
// stored, so the next way to give it out is New code.
export function IssuedCodePanel({ issued, onDone }: { issued: AccountCodeResponse; onDone: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const invitation = invitationText(issued.signInUrl, issued.code);

  useEffect(() => {
    panelRef.current?.focus();
  }, [issued]);

  return (
    <Card className="border-primary/30 outline-none" ref={panelRef} tabIndex={-1}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound aria-hidden="true" className="size-4" />
          Code for {issued.account.name}
        </CardTitle>
        <CardDescription>
          Copy it now: it is shown only this once. If it gets lost, use New code to make another.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {issued.account.status === "disabled" ? (
          <InlineNotice tone="warning">
            {DISABLED_CODE_NOTE} Enable it before you send the invitation.
          </InlineNotice>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded-lg bg-muted px-3 py-2 font-mono text-lg tracking-wider break-all">
            {issued.code}
          </code>
          <CopyButton label="Copy code" text={issued.code} />
        </div>
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Invitation</p>
            <CopyButton label="Copy invitation" text={invitation} />
          </div>
          <p className="rounded-lg border border-border/80 bg-surface-subtle px-3 py-2 text-sm break-words">
            {invitation}
          </p>
        </div>
        {isLocalAddress(issued.signInUrl) ? (
          <InlineNotice tone="warning">
            This address only works on this computer. Replace it with the deployed site&apos;s address
            before you send the invitation.
          </InlineNotice>
        ) : null}
        <div>
          <Button onClick={onDone} size="sm" type="button">
            Done
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
