import { describe, expect, it } from "vitest";

import {
  MAX_DISPLAY_NAME_LENGTH,
  getEyeIrisTint,
  getEyeLabelColor,
  getPlayerSpawnPosition,
  sanitizeDisplayName,
} from "./eyeAppearance";

describe("eyeAppearance", () => {
  it("gives distinct deterministic iris tints to Orion, Nova, and human visitors", () => {
    const orion = getEyeIrisTint("ai-agent-1");
    const nova = getEyeIrisTint("ai-agent-2");
    const humanA1 = getEyeIrisTint("visitor-abc");
    const humanA2 = getEyeIrisTint("visitor-abc");

    expect(orion).not.toEqual(nova);
    expect(humanA1).toEqual(humanA2);
    expect(getEyeLabelColor("ai-agent-1")).toBe("#7dd3fc");
    expect(getEyeLabelColor("ai-agent-2")).toBe("#d8b4fe");
    expect(getEyeLabelColor("visitor-abc")).toBe("#fde68a");
  });

  it("sanitizes display names, strips control characters, caps length, and falls back", () => {
    expect(sanitizeDisplayName("  Alice   Smith \n\t ", "abc123")).toBe(
      "Alice Smith",
    );
    expect(sanitizeDisplayName("\u0000\u0007   ", "abc123")).toBe("abc123");
    expect(sanitizeDisplayName("a".repeat(50), "abc123")).toHaveLength(
      MAX_DISPLAY_NAME_LENGTH,
    );
  });

  it("spreads visitors deterministically across non-overlapping arrival slots", () => {
    const a1 = getPlayerSpawnPosition("visitor-a");
    const a2 = getPlayerSpawnPosition("visitor-a");
    const b = getPlayerSpawnPosition("visitor-b");

    expect(a1).toEqual(a2);
    expect(a1).not.toEqual(b);
    expect(Math.hypot(a1[0] - b[0], a1[2] - b[2])).toBeGreaterThanOrEqual(18);
    expect(a1[0]).toBeGreaterThanOrEqual(12);
    expect(a1[0]).toBeLessThanOrEqual(84);
    expect(a1[2]).toBeGreaterThanOrEqual(102);
    expect(a1[2]).toBeLessThanOrEqual(138);
  });
});
