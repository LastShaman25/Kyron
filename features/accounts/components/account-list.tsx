"use client";

import { KeyRound, LoaderCircle, Pencil, UserCheck, UserX } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineNotice } from "@/components/ui/inline-notice";
import {
  accountBadges,
  allowedActions,
  disableWarning,
  lastSignInText,
  messageFromError,
  newCodeWarning,
  ROLE_LABELS,
  signInText,
} from "@/features/accounts/account-helpers";
import { issueNewAccountCode, updateAccount } from "@/features/accounts/api";
import { EditAccountForm } from "@/features/accounts/components/edit-account-form";
import type { AccountCodeResponse, AccountItem } from "@/types/api";

type AccountChangeHandlers = {
  onChanged: (account: AccountItem) => void;
  onCodeIssued: (issued: AccountCodeResponse) => void;
};

export function AccountList({
  accounts,
  ...handlers
}: AccountChangeHandlers & { accounts: AccountItem[] }) {
  return (
    <ul className="grid divide-y divide-border/80 overflow-hidden rounded-xl border border-border/90 bg-card">
      {accounts.map((account) => (
        <AccountRow account={account} key={account.id} {...handlers} />
      ))}
    </ul>
  );
}

// New code and Disable end the person's sessions, so each asks first.
type Confirming = "code" | "disable" | null;

function AccountRow({ account, onChanged, onCodeIssued }: AccountChangeHandlers & { account: AccountItem }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actions = allowedActions(account);

  async function run(action: () => Promise<void>, fallback: string) {
    setWorking(true);
    setError(null);

    try {
      await action();
      setConfirming(null);
    } catch (actionError) {
      setError(messageFromError(actionError, fallback));
    } finally {
      setWorking(false);
    }
  }

  const issueCode = () =>
    run(async () => onCodeIssued(await issueNewAccountCode(account.id)), "A new code could not be made.");
  const setStatus = (status: AccountItem["status"]) =>
    run(
      async () => onChanged((await updateAccount(account.id, { status })).account),
      status === "disabled" ? "The account could not be disabled." : "The account could not be enabled.",
    );

  return (
    <li className="grid gap-3 px-5 py-4">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <AccountSummary account={account} />
        {editing ? null : (
          <div className="flex shrink-0 flex-wrap gap-1.5">
            <Button
              disabled={working}
              onClick={() => {
                setConfirming(null);
                setEditing(true);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <Pencil aria-hidden="true" />
              Edit
            </Button>
            {actions.newCode ? (
              <Button
                disabled={working}
                onClick={() => setConfirming("code")}
                size="sm"
                type="button"
                variant="outline"
              >
                <KeyRound aria-hidden="true" />
                New code
              </Button>
            ) : null}
            {actions.disable ? (
              <Button
                disabled={working}
                onClick={() => setConfirming("disable")}
                size="sm"
                type="button"
                variant="ghost"
              >
                <UserX aria-hidden="true" />
                Disable
              </Button>
            ) : null}
            {actions.enable ? (
              <Button
                disabled={working}
                onClick={() => void setStatus("active")}
                size="sm"
                type="button"
                variant="outline"
              >
                {working ? (
                  <LoaderCircle aria-hidden="true" className="animate-spin" />
                ) : (
                  <UserCheck aria-hidden="true" />
                )}
                Enable
              </Button>
            ) : null}
          </div>
        )}
      </div>

      {editing ? (
        <EditAccountForm
          account={account}
          onCancel={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            onChanged(saved);
          }}
        />
      ) : null}

      {confirming === "code" ? (
        <ConfirmBar
          confirmLabel="Make a new code"
          message={newCodeWarning(account)}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void issueCode()}
          working={working}
        />
      ) : null}
      {confirming === "disable" ? (
        <ConfirmBar
          confirmLabel="Disable account"
          destructive
          message={disableWarning(account)}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void setStatus("disabled")}
          working={working}
        />
      ) : null}

      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
    </li>
  );
}

function AccountSummary({ account }: { account: AccountItem }) {
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <p className="truncate font-medium">{account.name}</p>
        <Badge variant={account.role === "admin" ? "info" : "neutral"}>{ROLE_LABELS[account.role]}</Badge>
        {accountBadges(account).map((badge) => (
          <Badge key={badge.label} variant={badge.tone}>
            {badge.label}
          </Badge>
        ))}
      </div>
      <p className="truncate text-sm text-muted-foreground">{account.email ?? "No email"}</p>
      <p className="text-xs text-muted-foreground">
        {signInText(account)} {lastSignInText(account)}
      </p>
    </div>
  );
}

function ConfirmBar({
  confirmLabel,
  destructive = false,
  message,
  onCancel,
  onConfirm,
  working,
}: {
  confirmLabel: string;
  destructive?: boolean;
  message: string;
  onCancel: () => void;
  onConfirm: () => void;
  working: boolean;
}) {
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-warning/25 bg-warning/5 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
      role="group"
    >
      <p>{message}</p>
      <div className="flex shrink-0 gap-2">
        <Button disabled={working} onClick={onCancel} size="sm" type="button" variant="outline">
          Cancel
        </Button>
        <Button
          disabled={working}
          onClick={onConfirm}
          size="sm"
          type="button"
          variant={destructive ? "destructive" : "default"}
        >
          {working ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : null}
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}
