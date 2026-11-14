import type { Metadata } from "next";

import { AccountsPage } from "@/features/accounts/components/accounts-page";

export const metadata: Metadata = {
  title: "Accounts — CPE Course Studio",
};

// The layout limits this page to the admin; the API checks again.
export default function Page() {
  return <AccountsPage />;
}
