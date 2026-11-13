const NUL = "\u0000";

// Postgres refuses the NUL character in text and JSONB ("unsupported Unicode
// escape sequence"). Kyron's text sometimes carries one (seen where a LaTeX
// backslash belonged), so it is dropped from every string, at any depth.
export function withoutNulCharacters<T>(value: T): T {
  return dropNul(value) as T;
}

// JSON text for a JSONB column, with every NUL character dropped.
export function jsonWithoutNul(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => (typeof item === "string" ? stripNul(item) : item));
}

function dropNul(value: unknown): unknown {
  if (typeof value === "string") {
    return stripNul(value);
  }

  if (Array.isArray(value)) {
    return value.map(dropNul);
  }

  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [stripNul(key), dropNul(item)]));
  }

  return value;
}

function stripNul(text: string): string {
  return text.includes(NUL) ? text.replaceAll(NUL, "") : text;
}
