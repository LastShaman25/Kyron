import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getAppBaseUrl, getInvitationSiteUrl, getKyronMcpEnv } from "@/server/env";

const ENV_NAMES = ["APP_BASE_URL", "VERCEL_PROJECT_PRODUCTION_URL", "KYRON_OAUTH_CLIENT_ID", "VERCEL"] as const;

afterEach(() => {
  ENV_NAMES.forEach((name) => delete process.env[name]);
});

describe("app address and Kyron client file", () => {
  it("uses Vercel's production address when APP_BASE_URL is not set", () => {
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "course-studio.vercel.app";

    expect(getAppBaseUrl()).toBe("https://course-studio.vercel.app");

    process.env.APP_BASE_URL = "https://courses.stevens.edu/";

    expect(getAppBaseUrl()).toBe("https://courses.stevens.edu");
  });

  it("serves its own client file on an https deployment", () => {
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "course-studio.vercel.app";

    expect(getKyronMcpEnv()).toMatchObject({
      KYRON_OAUTH_CLIENT_ID: "https://course-studio.vercel.app/oauth/kyron-client.json",
      KYRON_OAUTH_CLIENT_SELF_HOSTED: true,
      KYRON_OAUTH_REDIRECT_URI: "https://course-studio.vercel.app/api/kyron-mcp/oauth/callback",
    });
  });

  it("keeps a client file hosted elsewhere when KYRON_OAUTH_CLIENT_ID is set", () => {
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "course-studio.vercel.app";
    process.env.KYRON_OAUTH_CLIENT_ID = "https://gist.githack.com/user/gist/raw/kyron-client.json";

    expect(getKyronMcpEnv()).toMatchObject({
      KYRON_OAUTH_CLIENT_ID: "https://gist.githack.com/user/gist/raw/kyron-client.json",
      KYRON_OAUTH_CLIENT_SELF_HOSTED: false,
    });
  });

  it("ignores local Kyron settings copied onto a Vercel deployment", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    process.env.VERCEL = "1";
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "kyron-neon.vercel.app";
    process.env.APP_BASE_URL = "http://localhost:3000";
    process.env.KYRON_OAUTH_CLIENT_ID = "https://gist.githack.com/user/gist/raw/kyron-client.json";

    expect(getAppBaseUrl()).toBe("https://kyron-neon.vercel.app");
    expect(getKyronMcpEnv()).toMatchObject({
      KYRON_OAUTH_CLIENT_ID: "https://kyron-neon.vercel.app/oauth/kyron-client.json",
      KYRON_OAUTH_CLIENT_SELF_HOSTED: true,
      KYRON_OAUTH_REDIRECT_URI: "https://kyron-neon.vercel.app/api/kyron-mcp/oauth/callback",
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps a custom domain and the site's own client file on a Vercel deployment", () => {
    process.env.VERCEL = "1";
    process.env.APP_BASE_URL = "https://courses.stevens.edu";
    process.env.KYRON_OAUTH_CLIENT_ID = "https://courses.stevens.edu/oauth/kyron-client.json";

    expect(getAppBaseUrl()).toBe("https://courses.stevens.edu");
    expect(getKyronMcpEnv()).toMatchObject({
      KYRON_OAUTH_CLIENT_ID: "https://courses.stevens.edu/oauth/kyron-client.json",
      KYRON_OAUTH_REDIRECT_URI: "https://courses.stevens.edu/api/kyron-mcp/oauth/callback",
    });
  });

  it("points invitations at the production site, even when made on localhost", () => {
    process.env.APP_BASE_URL = "http://localhost:3000";

    expect(getInvitationSiteUrl()).toBe("http://localhost:3000");

    process.env.VERCEL_PROJECT_PRODUCTION_URL = "kyron-neon.vercel.app";

    expect(getInvitationSiteUrl()).toBe("https://kyron-neon.vercel.app");
  });

  it("has no client ID on plain localhost without a hosted file", () => {
    expect(getKyronMcpEnv()).toMatchObject({ KYRON_OAUTH_CLIENT_ID: null, KYRON_OAUTH_CLIENT_SELF_HOSTED: false });
  });

  it("serves the client file as JSON whose client_id is its own address", async () => {
    process.env.APP_BASE_URL = "https://course-studio.vercel.app";

    const { GET } = await import("@/app/oauth/kyron-client.json/route");
    const response = GET();

    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toMatchObject({
      client_id: "https://course-studio.vercel.app/oauth/kyron-client.json",
      client_name: "CPE Course Studio",
      redirect_uris: ["https://course-studio.vercel.app/api/kyron-mcp/oauth/callback"],
      token_endpoint_auth_method: "none",
      scope: "read write",
    });
  });
});
