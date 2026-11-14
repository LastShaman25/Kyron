// Read by proxy.ts as well as server code, so this module avoids "server-only".

// Pages and API routes that need a signed-in user. Each entry also covers
// everything that starts with it ("/drafts" covers "/drafts/new").
const PROTECTED_PREFIXES = [
  "/drafts",
  "/batches",
  "/sources",
  "/kyron",
  "/qa",
  "/logs",
  "/accounts",
  "/api/qa",
  "/api/batches",
  "/api/production",
  "/api/logs",
  "/api/drafts",
  "/api/draft-workspaces",
  "/api/organization",
  "/api/kyron-folders",
  "/api/kyron-mcp",
  "/api/kyron-content",
  "/api/source-files",
  "/api/uploads",
  "/api/accounts",
];

// Authenticated by CRON_SECRET in the route itself, not by a user session.
const MACHINE_PATHS = new Set(["/api/qa/driver"]);

export function requiresSignIn(pathname: string): boolean {
  // Matching ignores case, as the earlier route matcher did.
  const path = pathname.toLowerCase();

  if (MACHINE_PATHS.has(path.replace(/\/+$/, ""))) {
    return false;
  }

  return PROTECTED_PREFIXES.some((prefix) => path.startsWith(prefix));
}
