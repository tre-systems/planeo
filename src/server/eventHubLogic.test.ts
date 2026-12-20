import { describe, expect, it } from "vitest";

import { WIRE_FORMAT_VERSION } from "../domain/common";

import {
  BOX_COLORS,
  buildAgentSeedEyes,
  buildHostEvent,
  buildInitialBoxes,
  clampBoxPosition,
  findStaleEyeIds,
  mergeBox,
  mergeEye,
  pickHost,
  startOfUtcDay,
} from "./eventHubLogic";

import type { BoxEventType } from "../domain/box";
import type { EyeUpdateType } from "../domain/event";

const now = 1000;

describe("mergeEye", () => {
  it("creates a new eye from a position", () => {
    expect(mergeEye(undefined, { id: "u1", p: [1, 2, 3] }, now)).toEqual({
      v: WIRE_FORMAT_VERSION,
      type: "eyeUpdate",
      id: "u1",
      p: [1, 2, 3],
      t: now,
    });
  });

  it("merges absent fields from the existing record (last-write-wins)", () => {
    const existing: EyeUpdateType = {
      v: WIRE_FORMAT_VERSION,
      type: "eyeUpdate",
      id: "u1",
      p: [1, 2, 3],
      l: [4, 5, 6],
      name: "Ann",
      t: 1,
    };
    // Incoming updates only lookAt; position and name fall back to existing.
    expect(mergeEye(existing, { id: "u1", l: [7, 8, 9] }, now)).toEqual({
      v: WIRE_FORMAT_VERSION,
      type: "eyeUpdate",
      id: "u1",
      p: [1, 2, 3],
      l: [7, 8, 9],
      name: "Ann",
      t: now,
    });
  });

  it("lets an incoming field override the existing one", () => {
    const existing: EyeUpdateType = {
      v: WIRE_FORMAT_VERSION,
      type: "eyeUpdate",
      id: "u1",
      p: [1, 1, 1],
      t: 1,
    };
    expect(mergeEye(existing, { id: "u1", p: [9, 9, 9] }, now)?.p).toEqual([
      9, 9, 9,
    ]);
  });

  it("returns null when there is no position anywhere", () => {
    expect(mergeEye(undefined, { id: "u1", l: [1, 2, 3] }, now)).toBeNull();
  });
});

describe("mergeBox", () => {
  const existing: BoxEventType = {
    v: WIRE_FORMAT_VERSION,
    type: "box",
    id: "b1",
    p: [0, 0, 0],
    o: [0, 0, 0],
    lv: [2, 0, -1],
    av: [0, 0.5, 0],
    c: "#FF0000",
    t: 1,
  };

  it("updates the pose while preserving the color and velocities", () => {
    expect(mergeBox(existing, { id: "b1", p: [1, 2, 3] }, now)).toEqual({
      v: WIRE_FORMAT_VERSION,
      type: "box",
      id: "b1",
      p: [1, 2, 3],
      o: [0, 0, 0],
      lv: [2, 0, -1],
      av: [0, 0.5, 0],
      c: "#FF0000",
      t: now,
    });
  });

  it("updates linear and angular velocities when supplied", () => {
    expect(
      mergeBox(existing, { id: "b1", lv: [0, 0, 0], av: [0.1, 0.2, 0.3] }, now),
    ).toMatchObject({ lv: [0, 0, 0], av: [0.1, 0.2, 0.3] });
  });

  it("drops an update for an unknown box (no existing color)", () => {
    expect(
      mergeBox(undefined, { id: "b1", p: [1, 2, 3], o: [0, 0, 0] }, now),
    ).toBeNull();
  });

  it("clamps drifted cubes inside the arena radius and rescues fallen cubes", () => {
    const clamped = clampBoxPosition([300, -12, 0], 120);
    expect(clamped[0]).toBeCloseTo(120, 2);
    expect(clamped[1]).toBe(-12);
    expect(clamped[2]).toBeCloseTo(0, 2);

    const rescued = clampBoxPosition([10, -40, 15], 120);
    expect(rescued).toEqual([10, 5, 15]);
  });
});

describe("buildHostEvent", () => {
  it("snapshots box poses/velocities and includes the authoritative agents", () => {
    const boxes = new Map<string, BoxEventType>([
      [
        "b1",
        {
          v: WIRE_FORMAT_VERSION,
          type: "box",
          id: "b1",
          p: [4, 5, 6],
          o: [0, 0.1, 0],
          lv: [3, 0, -2],
          av: [0, 0.4, 0],
          c: "#00FF00",
          t: now,
        },
      ],
      [
        "b2",
        {
          v: WIRE_FORMAT_VERSION,
          type: "box",
          id: "b2",
          p: [0, 0, 0],
          o: [0, 0, 0],
          c: "#FF0000",
          t: now,
        },
      ],
    ]);
    const agents = [{ id: "a1", displayName: "Ada" }];
    expect(buildHostEvent("client-2", boxes, agents)).toEqual({
      v: WIRE_FORMAT_VERSION,
      type: "host",
      hostId: "client-2",
      agents,
      boxes: {
        b1: { p: [4, 5, 6], o: [0, 0.1, 0], lv: [3, 0, -2], av: [0, 0.4, 0] },
        b2: { p: [0, 0, 0], o: [0, 0, 0], lv: [0, 0, 0], av: [0, 0, 0] },
      },
    });
  });
});

describe("findStaleEyeIds", () => {
  it("returns only non-protected eyes older than maxAge", () => {
    const eyes = new Map<string, EyeUpdateType>([
      [
        "fresh",
        {
          v: WIRE_FORMAT_VERSION,
          type: "eyeUpdate",
          id: "fresh",
          p: [0, 0, 0],
          t: 990,
        },
      ],
      [
        "stale",
        {
          v: WIRE_FORMAT_VERSION,
          type: "eyeUpdate",
          id: "stale",
          p: [0, 0, 0],
          t: 100,
        },
      ],
      [
        "ai-agent-1",
        {
          v: WIRE_FORMAT_VERSION,
          type: "eyeUpdate",
          id: "ai-agent-1",
          p: [20, -11.9, 5],
          t: 100,
        },
      ],
    ]);
    expect(findStaleEyeIds(eyes, now, 30, new Set(["ai-agent-1"]))).toEqual([
      "stale",
    ]);
  });
});

describe("pickHost", () => {
  it("picks the first (oldest) client id from plain strings", () => {
    expect(pickHost(["a", "b", "c"])).toBe("a");
  });

  it("prefers the oldest active client over idle pre-start clients", () => {
    expect(
      pickHost([
        { clientId: "prestart-1", active: false },
        { clientId: "active-1", active: true },
        { clientId: "active-2", active: true },
      ]),
    ).toBe("active-1");
  });

  it("falls back to the oldest connected client when nobody is active yet", () => {
    expect(
      pickHost([
        { clientId: "prestart-1", active: false },
        { clientId: "prestart-2", active: false },
      ]),
    ).toBe("prestart-1");
  });

  it("yields Host from idle/hidden active clients to an active foreground client", () => {
    expect(
      pickHost([
        { clientId: "idle-host", active: true, aiReady: false, connectedAt: 1 },
        {
          clientId: "foreground-viewer",
          active: true,
          aiReady: true,
          connectedAt: 2,
        },
      ]),
    ).toBe("foreground-viewer");
  });

  it("keeps the oldest active client when all active clients are idle/hidden", () => {
    expect(
      pickHost([
        { clientId: "prestart", active: false, aiReady: false, connectedAt: 1 },
        { clientId: "idle-1", active: true, aiReady: false, connectedAt: 2 },
        { clientId: "idle-2", active: true, aiReady: false, connectedAt: 3 },
      ]),
    ).toBe("idle-1");
  });

  it("sorts deterministically by connectedAt regardless of iteration order", () => {
    expect(
      pickHost([
        { clientId: "newer", active: true, aiReady: true, connectedAt: 200 },
        { clientId: "older", active: true, aiReady: true, connectedAt: 100 },
      ]),
    ).toBe("older");
  });

  it("returns undefined when nobody is connected", () => {
    expect(pickHost([])).toBeUndefined();
  });
});

describe("buildInitialBoxes", () => {
  it("lays out N boxes centered along X with palette colors", () => {
    const boxes = buildInitialBoxes(5, now);
    expect(boxes.map((b) => b.id)).toEqual([
      "box_1",
      "box_2",
      "box_3",
      "box_4",
      "box_5",
    ]);
    expect(boxes[0].p).toEqual([-30, 5, -20]);
    expect(boxes[4].p).toEqual([30, 5, -20]);
    expect(boxes[0].c).toBe(BOX_COLORS[0]);
  });

  it("cycles colors past the palette length", () => {
    const boxes = buildInitialBoxes(BOX_COLORS.length + 1, now);
    expect(boxes[BOX_COLORS.length].c).toBe(BOX_COLORS[0]);
  });

  it("returns nothing for zero boxes", () => {
    expect(buildInitialBoxes(0, now)).toEqual([]);
  });
});

describe("buildAgentSeedEyes", () => {
  const agents = [
    { id: "a1", displayName: "Orion" },
    { id: "a2", displayName: "Nova" },
    { id: "a3", displayName: "Vega" },
  ];

  it("seeds up to totalAgents in a gallery arc facing the center cubes", () => {
    const eyes = buildAgentSeedEyes(agents, 3, -11.9, now);
    expect(eyes).toHaveLength(3);
    expect(eyes[0]).toMatchObject({
      v: WIRE_FORMAT_VERSION,
      id: "a1",
      name: "Orion",
      p: [24, -11.9, 14],
    });
    expect(eyes[1]).toMatchObject({
      v: WIRE_FORMAT_VERSION,
      id: "a2",
      name: "Nova",
      p: [-26, -11.9, 14],
    });
    expect(eyes[2]).toMatchObject({
      v: WIRE_FORMAT_VERSION,
      id: "a3",
      name: "Vega",
      p: [0, -11.9, 34],
    });
    // Each seeded agent faces inward toward the cubes around (0, y, -20).
    for (const eye of eyes) {
      expect(eye.l![2]).toBeLessThan(eye.p![2]);
    }
  });

  it("seeds none when totalAgents is 0", () => {
    expect(buildAgentSeedEyes(agents, 0, -11.9, now)).toEqual([]);
  });
});

describe("startOfUtcDay", () => {
  it("floors any timestamp to 00:00:00.000 UTC of that date", () => {
    const sample = Date.UTC(2026, 11, 20, 17, 46, 14, 512);
    expect(startOfUtcDay(sample)).toBe(Date.UTC(2026, 11, 20, 0, 0, 0, 0));
  });
});
