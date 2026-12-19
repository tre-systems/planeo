import { describe, expect, it } from "vitest";

import {
  computeConversationTargets,
  type EyePairingCandidate,
} from "./eyePairing";

const eye = (
  id: string,
  x: number,
  z: number,
  status: EyePairingCandidate["status"] = "visible",
  conversationalTargetId?: string,
): EyePairingCandidate => ({
  id,
  position: { x, y: -11.9, z },
  status,
  conversationalTargetId,
});

describe("computeConversationTargets", () => {
  it("pairs nearby free eyes and excludes myId", () => {
    const eyes = {
      me: eye("me", 0, 0),
      a: eye("a", 0, 0),
      b: eye("b", 3, 0),
      far: eye("far", 20, 0),
    };
    const targets = computeConversationTargets(eyes, "me", 5);
    expect(targets["me"]).toBeUndefined();
    expect(targets["a"]).toBe("b");
    expect(targets["b"]).toBe("a");
    expect(targets["far"]).toBeUndefined();
  });

  it("drops an existing target when it vanishes, disappears, or moves out of range", () => {
    const eyes = {
      a: eye("a", -30, 0, "visible", "gone"),
      b: eye("b", 0, 0, "visible", "fading"),
      fading: eye("fading", 1, 0, "disappearing"),
      c: eye("c", 30, 0, "visible", "d"),
      d: eye("d", 40, 0, "visible", "c"),
    };
    const targets = computeConversationTargets(eyes, "me", 5);
    expect(targets["a"]).toBeUndefined();
    expect(targets["b"]).toBeUndefined();
    expect(targets["c"]).toBeUndefined();
    expect(targets["d"]).toBeUndefined();
  });

  it("keeps an existing valid partner at exactly the threshold distance", () => {
    const eyes = {
      a: eye("a", 0, 0, "visible", "b"),
      b: eye("b", 5, 0, "visible", "a"),
    };
    const targets = computeConversationTargets(eyes, "me", 5);
    expect(targets["a"]).toBe("b");
    expect(targets["b"]).toBe("a");
  });

  it("does not steal an already-paired eye", () => {
    const eyes = {
      a: eye("a", 0, 0, "visible", "b"),
      b: eye("b", 1, 0, "visible", "a"),
      c: eye("c", 1.5, 0),
    };
    const targets = computeConversationTargets(eyes, "me", 5);
    expect(targets["a"]).toBe("b");
    expect(targets["b"]).toBe("a");
    expect(targets["c"]).toBeUndefined();
  });
});
