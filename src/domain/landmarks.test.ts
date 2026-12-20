import { describe, expect, it } from "vitest";

import {
  CENTRAL_PLINTH_RADIUS,
  GALLERY_LANDMARKS,
  findPlinthBox,
} from "./landmarks";

describe("landmarks", () => {
  it("defines the central plinth and four perimeter architectural landmarks", () => {
    const ids = GALLERY_LANDMARKS.map((lm) => lm.id);
    expect(ids).toEqual([
      "central-plinth",
      "north-obelisk",
      "east-archway",
      "west-spire",
      "south-pillars",
    ]);
  });

  it("finds the closest art cube currently resting on the Central Plinth", () => {
    expect(findPlinthBox([])).toBeNull();
    expect(
      findPlinthBox([
        { id: "box_1", color: "#FF0000", x: 30, z: -20 },
        {
          id: "box_2",
          color: "#00FF00",
          x: 0,
          z: -(CENTRAL_PLINTH_RADIUS + 2),
        },
      ]),
    ).toBeNull();

    expect(
      findPlinthBox([
        { id: "box_1", color: "#FF0000", x: 12, z: 4 },
        { id: "box_2", color: "#FFFF00", x: -3, z: 2 },
        { id: "box_3", color: "#0000FF", x: 40, z: -10 },
      ]),
    ).toEqual({ id: "box_2", color: "#FFFF00", x: -3, z: 2 });
  });
});
