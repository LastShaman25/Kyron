import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { getWorkspaceAccount } from "@/server/identity/current-user";
import { END_SESSION_PATH } from "@/server/identity/session-token";

export async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const account = await getWorkspaceAccount();

  if (!account) {
    // Clears a cookie that no longer works, so /sign-in doesn't bounce back.
    redirect(END_SESSION_PATH);
  }

  return <WorkspaceShell account={account}>{children}</WorkspaceShell>;
}
