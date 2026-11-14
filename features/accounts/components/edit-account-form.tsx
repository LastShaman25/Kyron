"use client";

import { LoaderCircle, Save } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { InlineNotice } from "@/components/ui/inline-notice";
import {
  accountChanges,
  editFieldsFor,
  messageFromError,
  roleLockedReason,
  type AccountFormFields,
} from "@/features/accounts/account-helpers";
import { updateAccount } from "@/features/accounts/api";
import { AccountFields } from "@/features/accounts/components/account-fields";
import type { AccountItem } from "@/types/api";

export function EditAccountForm({
  account,
  onCancel,
  onSaved,
}: {
  account: AccountItem;
  onCancel: () => void;
  onSaved: (account: AccountItem) => void;
}) {
  const [fields, setFields] = useState<AccountFormFields>(() => editFieldsFor(account));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const changes = accountChanges(account, fields);

    if (!changes) {
      onCancel();
      return;
    }

    setSaving(true);
    setError(null);

    try {
      onSaved((await updateAccount(account.id, changes)).account);
    } catch (saveError) {
      setError(messageFromError(saveError, "The account could not be saved."));
      setSaving(false);
    }
  }

  return (
    <form
      className="grid gap-3 rounded-lg border border-border/80 bg-surface-subtle p-4"
      onSubmit={(event) => void handleSubmit(event)}
    >
      <AccountFields
        disabled={saving}
        fields={fields}
        idPrefix={`edit-${account.id}`}
        onChange={setFields}
        roleLockedReason={roleLockedReason(account)}
      />
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={saving || !fields.name.trim()} size="sm" type="submit">
          {saving ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
          Save
        </Button>
        <Button disabled={saving} onClick={onCancel} size="sm" type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </form>
  );
}
