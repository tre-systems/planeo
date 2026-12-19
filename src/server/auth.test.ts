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
    const res = await authorizeAiRequest(
      new Headers(),
      { AI_REQUIRE_AUTH: "true" },
      { allowByok: true },
    );
    expect(res).toEqual({ mode: "denied" });

    const unsetRes = await authorizeAiRequest(
      new Headers(),
      {},
      { allowByok: true },
    );
    expect(unsetRes).toEqual({ mode: "denied" });
  });

  it("allows open access only when AI_REQUIRE_AUTH is explicitly false and no tokens exist", async () => {
    const open = await authorizeAiRequest(
      new Headers(),
      { AI_REQUIRE_AUTH: "false" },
      { allowByok: false },
    );
    expect(open).toEqual({ mode: "open" });

    const gated = await authorizeAiRequest(
      new Headers(),
      { AI_REQUIRE_AUTH: "false", AI_ACCESS_TOKEN: "secret" },
      { allowByok: false },
    );
    expect(gated).toEqual({ mode: "denied" });
  });

  it("grants owner mode for a valid bearer token", async () => {
    const headers = new Headers({ Authorization: "Bearer my-passcode" });
    const res = await authorizeAiRequest(
      headers,
      { AI_REQUIRE_AUTH: "true", AI_ACCESS_TOKEN: "my-passcode" },
      { allowByok: true },
    );
    expect(res).toEqual({ mode: "owner" });
  });

  it("grants byok mode only when allowByok is true", async () => {
    const headers = new Headers({ "X-Gemini-Api-Key": "AIzaSy-test-key" });
    const geminiRes = await authorizeAiRequest(
      headers,
      { AI_REQUIRE_AUTH: "true" },
      { allowByok: true },
    );
    expect(geminiRes).toEqual({ mode: "byok", byokApiKey: "AIzaSy-test-key" });

    const ttsRes = await authorizeAiRequest(
      headers,
      { AI_REQUIRE_AUTH: "true" },
      { allowByok: false },
    );
    expect(ttsRes).toEqual({ mode: "denied" });
  });

  it("grants free-tier on AI routes when enabled, but never on TTS routes", async () => {
    const aiRes = await authorizeAiRequest(
      new Headers(),
      { AI_REQUIRE_AUTH: "true", AI_PUBLIC_FREE_TIER: "true" },
      { allowByok: true, allowPublicFreeTier: true },
    );
    expect(aiRes).toEqual({ mode: "free-tier" });

    // Even with AI_PUBLIC_FREE_TIER="true", TTS must remain denied for public visitors.
    const ttsRes = await authorizeAiRequest(
      new Headers(),
      { AI_REQUIRE_AUTH: "true", AI_PUBLIC_FREE_TIER: "true" },
      { allowByok: false, allowPublicFreeTier: false },
    );
    expect(ttsRes).toEqual({ mode: "denied" });

    // BYOK and owner credentials still take precedence over free-tier.
    const byokOverFree = await authorizeAiRequest(
      new Headers({ "X-Gemini-Api-Key": "AIzaSy-visitor" }),
      { AI_REQUIRE_AUTH: "true", AI_PUBLIC_FREE_TIER: "true" },
      { allowByok: true, allowPublicFreeTier: true },
    );
    expect(byokOverFree).toEqual({
      mode: "byok",
      byokApiKey: "AIzaSy-visitor",
    });
  });
});
