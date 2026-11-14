import type { ReactNode } from "react";

import { WorkspaceLayout } from "@/components/layout/workspace-layout";
import { InlineNotice } from "@/components/ui/inline-notice";
import { PageHeader } from "@/components/ui/page-header";
import { getWorkspaceAccount } from "@/server/identity/current-user";

// The Accounts page is for the admin only.
export default async function AccountsLayout({ children }: { children: ReactNode }) {
  const account = await getWorkspaceAccount();

  return (
    <WorkspaceLayout>
      {account?.role === "admin" ? (
        children
      ) : (
        <div className="grid gap-6">
          <PageHeader title="Accounts" />
          <InlineNotice tone="warning">Only the admin can manage accounts.</InlineNotice>
        </div>
      )}
    </WorkspaceLayout>
  );
}
