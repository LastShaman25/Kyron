"use client";

import { LoaderCircle, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { InlineNotice } from "@/components/ui/inline-notice";
import { PageHeader } from "@/components/ui/page-header";
import { messageFromError, upsertAccount } from "@/features/accounts/account-helpers";
import { listAccounts } from "@/features/accounts/api";
import { AccountList } from "@/features/accounts/components/account-list";
import { IssuedCodePanel } from "@/features/accounts/components/issued-code-panel";
import { NewAccountForm } from "@/features/accounts/components/new-account-form";
import type { AccountCodeResponse, AccountItem } from "@/types/api";

export function AccountsPage() {
  const [accounts, setAccounts] = useState<AccountItem[] | null>(null);
  const [invitationSiteUrl, setInvitationSiteUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // The only place a code is kept, until Done. It never goes in a URL.
  const [issued, setIssued] = useState<AccountCodeResponse | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const result = await listAccounts(controller.signal);

        if (!controller.signal.aborted) {
          setAccounts(result.accounts);
          setInvitationSiteUrl(result.invitationSiteUrl);
        }
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(messageFromError(loadError, "Accounts could not be loaded."));
        }
      }
    }

    void load();

    return () => controller.abort();
  }, []);

  function handleChanged(account: AccountItem) {
    setAccounts((current) => (current ? upsertAccount(current, account) : [account]));
  }

  // A code from a new account or from New code on a row. Only creating an
  // account closes the New account form, so a half-filled form survives a
  // New code on another row.
  function handleCodeIssued(result: AccountCodeResponse) {
    handleChanged(result.account);
    setIssued(result);
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        actions={
          creating ? null : (
            <Button onClick={() => setCreating(true)} type="button">
              <UserPlus aria-hidden="true" />
              New account
            </Button>
          )
        }
        description="Give each person their own sign-in code. Disable an account or give it a new code to sign the person out. CPE Admin and CPE Test are built in and sign in with the codes in the env file."
        title="Accounts"
      />
      {issued ? <IssuedCodePanel issued={issued} onDone={() => setIssued(null)} /> : null}
      {creating ? (
        <NewAccountForm
          invitationSiteUrl={invitationSiteUrl}
          onCancel={() => setCreating(false)}
          onCreated={(result) => {
            setCreating(false);
            handleCodeIssued(result);
          }}
        />
      ) : null}
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      {accounts === null && !error ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
          Loading accounts…
        </p>
      ) : null}
      {accounts ? (
        <AccountList accounts={accounts} onChanged={handleChanged} onCodeIssued={handleCodeIssued} />
      ) : null}
    </div>
  );
}
