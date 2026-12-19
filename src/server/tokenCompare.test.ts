import { describe, expect, it } from "vitest";

import { tokensEqual } from "./tokenCompare";

describe("tokensEqual", () => {
  it("matches identical ASCII and Unicode tokens", () => {
    expect(tokensEqual("secret-token-123", "secret-token-123")).toBe(true);
    expect(tokensEqual("tök€n", "tök€n")).toBe(true);
    expect(tokensEqual("", "")).toBe(true);
  });

  it("rejects undefined, different lengths, and single-bit differences", () => {
    expect(tokensEqual(undefined, "secret")).toBe(false);
    expect(tokensEqual("secret", "secret!")).toBe(false);
    expect(tokensEqual("secret1", "secret2")).toBe(false);
    expect(tokensEqual("", "secret")).toBe(false);
  });
});
