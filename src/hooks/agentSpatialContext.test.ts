import { describe, expect, it } from "vitest";

import {
  buildSpatialRadarSummary,
  relativeDirectionLabel,
} from "./agentSpatialContext";

describe("relativeDirectionLabel", () => {
  it("matches Three.js right-handed Y-up left/right conventions", () => {
    // Facing +X: +X is ahead, -Z is left (+90° Y turn), +Z is right (-90° Y turn).
    expect(relativeDirectionLabel(1, 0, 10, 0)).toBe("ahead");
    expect(relativeDirectionLabel(1, 0, -10, 0)).toBe("behind");
    expect(relativeDirectionLabel(1, 0, 0, -10)).toBe("left");
    expect(relativeDirectionLabel(1, 0, 0, 10)).toBe("right");
    expect(relativeDirectionLabel(1, 0, 10, -10)).toBe("ahead-left");
    expect(relativeDirectionLabel(1, 0, 10, 10)).toBe("ahead-right");
  });
});

describe("buildSpatialRadarSummary", () => {
  it("describes nearby agents, human visitors, and cubes in move squares", () => {
    const summary = buildSpatialRadarSummary({
      selfId: "ai-agent-1",
      position: [0, 0],
      lookAt: [0, -10], // facing -Z
      eyes: [
        { id: "ai-agent-1", name: "Orion", x: 0, z: 0 },
        { id: "ai-agent-2", name: "Nova", x: -20, z: -20 },
        { id: "ai-agent-3", name: "Vega", x: 30, z: 0 },
        { id: "user-1", name: "Rob", x: 0, z: -15 },
      ],
      boxes: [
        { id: "box_1", color: "#FF0000", x: 0, z: -30 },
        { id: "box_3", color: "#0000FF", x: 40, z: -10 },
      ],
    });

    expect(summary).toBeDefined();
    expect(summary).toContain("Nova (agent)");
    expect(summary).toContain("ahead-left");
    expect(summary).toContain("Vega (agent) 3 sq right");
    expect(summary).toContain("Rob (visitor) 1.5 sq ahead");
    expect(summary).toContain("red cube 3 sq ahead");
    expect(summary).toContain("Central Plinth");
    expect(summary).toContain("empty");
    expect(summary!.length).toBeLessThanOrEqual(580);
  });

  it("reports when a cube is showcasing on the Central Plinth and names the nearest landmark", () => {
    const summary = buildSpatialRadarSummary({
      selfId: "ai-agent-1",
      position: [60, 0],
      lookAt: [70, 0], // facing +X toward East Archway
      eyes: [],
      boxes: [{ id: "box_4", color: "#FFFF00", x: 2, z: -3 }],
    });
    expect(summary).toContain(
      "Central Plinth (6 sq behind) showcasing yellow cube",
    );
    expect(summary).toContain("East Archway 3.5 sq ahead");
  });

  it("adds a gallery-center hint when near the arena rim", () => {
    const summary = buildSpatialRadarSummary({
      selfId: "ai-agent-1",
      position: [105, 0],
      lookAt: [115, 0], // facing outward +X
      eyes: [],
      boxes: [],
      arenaRadius: 120,
    });
    expect(summary).toContain("gallery center 10.5 sq behind (near rim)");
  });
});
