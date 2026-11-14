import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: vi.fn(), recordLlmUsage: vi.fn() }));

import { internalErrorResponse, kyronErrorResponse } from "@/server/http/api-response";
import { AuthenticationRequiredError, ForbiddenError } from "@/server/identity/current-user";
import { KyronClientError } from "@/server/kyron/client";
import { logEvent } from "@/server/logging/writer";

const options = { context: "Test request failed", fallbackMessage: "It failed." };

describe("error responses for a signed-out or forbidden session", () => {
  it("answers 401 and 403, not 500, from the internal error response", async () => {
    const signedOut = internalErrorResponse(new AuthenticationRequiredError(), options);
    const forbidden = internalErrorResponse(new ForbiddenError(), options);

    expect(signedOut.status).toBe(401);
    expect((await signedOut.json()).error.code).toBe("UNAUTHORIZED");
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error.code).toBe("FORBIDDEN");
    // Not logged as an internal error.
    expect(vi.mocked(logEvent)).not.toHaveBeenCalled();
  });

  it("answers 401 and 403 from the Kyron error response", async () => {
    expect(kyronErrorResponse(new AuthenticationRequiredError(), options).status).toBe(401);
    expect(kyronErrorResponse(new ForbiddenError(), options).status).toBe(403);
  });

  it("keeps the other errors as they were", async () => {
    const internal = internalErrorResponse(new Error("database down"), options);

    expect(internal.status).toBe(500);
    expect(await internal.json()).toMatchObject({ error: { code: "INTERNAL_ERROR", message: "It failed." } });

    const kyron = kyronErrorResponse(
      new KyronClientError({ code: "KYRON_NOT_FOUND", message: "Not in Kyron.", retryable: false }),
      options,
    );

    expect(kyron.status).toBe(404);
    expect(kyronErrorResponse(new Error("boom"), options).status).toBe(500);
  });
});
