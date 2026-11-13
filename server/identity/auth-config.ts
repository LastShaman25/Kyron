// Read by proxy.ts as well as server code, so this module avoids "server-only".

const MIN_SESSION_SECRET_LENGTH = 32;

export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();

  if (
    !secret ||
    secret.startsWith("replace_with") ||
    secret.length < MIN_SESSION_SECRET_LENGTH
  ) {
    throw new Error(
      `SESSION_SECRET must be configured with at least ${MIN_SESSION_SECRET_LENGTH} characters.`,
    );
  }

  return secret;
}
