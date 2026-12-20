import { describe, expect, it } from "vitest";

import { ART_IMAGE_URLS, getBoxArtwork } from "./boxArtwork";

describe("getBoxArtwork", () => {
  it("maps the same boxId to the exact same painting and vertical face across clients", () => {
    expect(getBoxArtwork("box_1")).toEqual(getBoxArtwork("box_1"));
    expect(getBoxArtwork("custom-cube")).toEqual(getBoxArtwork("custom-cube"));
  });

  it("spreads all four Met Museum artworks across box_1..box_4 on vertical faces", () => {
    const assigned = ["box_1", "box_2", "box_3", "box_4"].map(getBoxArtwork);
    expect(new Set(assigned.map((a) => a.artUrl)).size).toBe(
      ART_IMAGE_URLS.length,
    );
    for (const item of assigned) {
      // Never place artwork on top (2) or bottom (3) faces.
      expect([0, 1, 4, 5]).toContain(item.faceIndex);
      expect(item.materialAttachName).toBe(`material-${item.faceIndex}`);
    }
  });
});
