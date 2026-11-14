"use client";

import { LoaderCircle, UserPlus } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InlineNotice } from "@/components/ui/inline-notice";
import { Input } from "@/components/ui/input";
import {
  isLocalAddress,
  messageFromError,
  newAccountRequest,
  type CodeMode,
  type NewAccountFields,
} from "@/features/accounts/account-helpers";
import { createAccount } from "@/features/accounts/api";
import { AccountFields } from "@/features/accounts/components/account-fields";
import { DEFAULT_NEW_ACCOUNT_ROLE } from "@/lib/roles";
import type { AccountCodeResponse } from "@/types/api";

const EMPTY_FIELDS: NewAccountFields = {
  name: "",
  email: "",
  role: DEFAULT_NEW_ACCOUNT_ROLE,
  codeMode: "generate",
  code: "",
};

export function NewAccountForm({
  invitationSiteUrl,
  onCancel,
  onCreated,
}: {
  invitationSiteUrl: string | null;
  onCancel: () => void;
  onCreated: (issued: AccountCodeResponse) => void;
}) {
  const [fields, setFields] = useState<NewAccountFields>(EMPTY_FIELDS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typingCode = fields.codeMode === "type";
  const ready = fields.name.trim() !== "" && (!typingCode || fields.code.trim() !== "");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);

    try {
      onCreated(await createAccount(newAccountRequest(fields)));
    } catch (saveError) {
      setError(messageFromError(saveError, "The account could not be created."));
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>New account</CardTitle>
        <CardDescription>
          The person signs in with their own code. You see the code once, after the account is created.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="grid gap-4" onSubmit={(event) => void handleSubmit(event)}>
          <AccountFields
            disabled={saving}
            fields={fields}
            idPrefix="new-account"
            onChange={(next) => setFields({ ...fields, ...next })}
          />
          <fieldset className="grid gap-2" disabled={saving}>
            <legend className="mb-1 text-xs font-medium">Code</legend>
            <CodeModeOption
              checked={!typingCode}
              label="Generate a code"
              mode="generate"
              onSelect={(codeMode) => setFields({ ...fields, codeMode })}
            />
            <CodeModeOption
              checked={typingCode}
              label="Type a code"
              mode="type"
              onSelect={(codeMode) => setFields({ ...fields, codeMode })}
            />
            {typingCode ? (
              <div className="grid max-w-sm gap-1.5 pl-6">
                <label className="sr-only" htmlFor="new-account-code">
                  Code
                </label>
                <Input
                  autoCapitalize="characters"
                  autoComplete="off"
                  id="new-account-code"
                  maxLength={200}
                  onChange={(event) => setFields({ ...fields, code: event.target.value })}
                  spellCheck={false}
                  value={fields.code}
                />
                <p className="text-xs text-muted-foreground">
                  At least 8 letters or numbers. Case, spaces and dashes don&apos;t matter. It can&apos;t
                  be one of the env codes.
                </p>
              </div>
            ) : null}
          </fieldset>
          {invitationSiteUrl && isLocalAddress(invitationSiteUrl) ? (
            <InlineNotice tone="warning">
              Invitations will point at {invitationSiteUrl}, which only works on this computer. Replace it
              with the deployed site&apos;s address before you send one.
            </InlineNotice>
          ) : null}
          {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
          <div className="flex flex-wrap gap-2">
            <Button disabled={saving || !ready} type="submit">
              {saving ? (
                <LoaderCircle aria-hidden="true" className="animate-spin" />
              ) : (
                <UserPlus aria-hidden="true" />
              )}
              Create account
            </Button>
            <Button disabled={saving} onClick={onCancel} type="button" variant="ghost">
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function CodeModeOption({
  checked,
  label,
  mode,
  onSelect,
}: {
  checked: boolean;
  label: string;
  mode: CodeMode;
  onSelect: (mode: CodeMode) => void;
}) {
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
      <input
        checked={checked}
        className="size-4 accent-primary"
        name="new-account-code-mode"
        onChange={() => onSelect(mode)}
        type="radio"
        value={mode}
      />
      {label}
    </label>
  );
}
