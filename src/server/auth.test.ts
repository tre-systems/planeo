import { describe, expect, it } from "vitest";

import { authorizeAiRequest, matchesOwnerToken } from "./auth";

describe("matchesOwnerToken", () => {
  it("matches either AI_ACCESS_TOKEN or WORLD_WRITE_TOKEN", () => {
    const env = {
      AI_ACCESS_TOKEN: "ai-secret",
      WORLD_WRITE_TOKEN: "world-secret",
    };
    expect(matchesOwnerToken("ai-secret", env)).toBe(true);
    expect(matchesOwnerToken("world-secret", env)).toBe(true);
    expect(matchesOwnerToken("wrong", env)).toBe(false);
    expect(matchesOwnerToken(undefined, env)).toBe(false);
  });
});

describe("authorizeAiRequest", () => {
  it("fails closed by default when AI_REQUIRE_AUTH is true or unset", async () => {
    const res = await authorizeAiRequest(new Headers(), {
      AI_REQUIRE_AUTH: "true",
    });
    expect(res).toEqual({ mode: "denied" });

    const unsetRes = await authorizeAiRequest(new Headers(), {});
    expect(unsetRes).toEqual({ mode: "denied" });
  });

  it("allows open access only when AI_REQUIRE_AUTH is explicitly false and no tokens exist", async () => {
    const open = await authorizeAiRequest(new Headers(), {
      AI_REQUIRE_AUTH: "false",
    });
    expect(open).toEqual({ mode: "open" });

    const gated = await authorizeAiRequest(new Headers(), {
      AI_REQUIRE_AUTH: "false",
      AI_ACCESS_TOKEN: "secret",
    });
    expect(gated).toEqual({ mode: "denied" });
  });

  it("grants owner mode for a valid bearer token", async () => {
    const headers = new Headers({ Authorization: "Bearer my-passcode" });
    const res = await authorizeAiRequest(headers, {
      AI_REQUIRE_AUTH: "true",
      AI_ACCESS_TOKEN: "my-passcode",
    });
    expect(res).toEqual({ mode: "owner" });
  });

  it("grants free-tier only when allowPublicFreeTier and AI_PUBLIC_FREE_TIER are enabled", async () => {
    const aiRes = await authorizeAiRequest(
      new Headers(),
      { AI_REQUIRE_AUTH: "true", AI_PUBLIC_FREE_TIER: "true" },
      { allowPublicFreeTier: true },
    );
    expect(aiRes).toEqual({ mode: "free-tier" });

    // Owner-only routes (such as /api/world/gather) never grant free-tier.
    const ownerOnlyRes = await authorizeAiRequest(
      new Headers(),
      { AI_REQUIRE_AUTH: "true", AI_PUBLIC_FREE_TIER: "true" },
      { allowPublicFreeTier: false },
    );
    expect(ownerOnlyRes).toEqual({ mode: "denied" });

    // Owner bearer tokens still take precedence over free-tier.
    const ownerOverFree = await authorizeAiRequest(
      new Headers({ Authorization: "Bearer owner-secret" }),
      {
        AI_REQUIRE_AUTH: "true",
        AI_PUBLIC_FREE_TIER: "true",
        AI_ACCESS_TOKEN: "owner-secret",
      },
      { allowPublicFreeTier: true },
    );
    expect(ownerOverFree).toEqual({ mode: "owner" });
  });
});
