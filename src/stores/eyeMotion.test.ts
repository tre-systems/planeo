import { Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { EYE_Y_POSITION } from "@/domain/sceneConstants";

import {
  GAZE_PROJECTION_DIST,
  stepEyePosition,
  stepSphericalGaze,
} from "./eyeMotion";

describe("eyeMotion", () => {
  it("smoothly accelerates and settles an AI agent onto targetPosition", () => {
    const pos = new Vector3(0, EYE_Y_POSITION, 0);
    const target = new Vector3(36, EYE_Y_POSITION, 0);
    const velocity = new Vector3();

    // After one frame, velocity builds smoothly without teleporting.
    stepEyePosition(pos, target, velocity, 1 / 60, true);
    expect(pos.x).toBeGreaterThan(0);
    expect(pos.x).toBeLessThan(2);
    expect(velocity.x).toBeGreaterThan(0);

    // After ~5 seconds of 60 FPS ticks, agent arrives cleanly and velocity settles.
    for (let i = 0; i < 300; i++) {
      stepEyePosition(pos, target, velocity, 1 / 60, true);
    }
    expect(pos.x).toBeCloseTo(36, 2);
    expect(pos.y).toBe(EYE_Y_POSITION);
    expect(velocity.length()).toBeLessThan(0.1);
  });

  it("rotates an exact 180-degree gaze reversal along a smooth horizontal arc without collapsing", () => {
    const pos = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(0, EYE_Y_POSITION, -GAZE_PROJECTION_DIST);
    const desired = new Vector3(0, 0, 1);

    let sawSidewaysArc = false;
    for (let i = 0; i < 160; i++) {
      stepSphericalGaze(pos, lookAt, desired, 1 / 60, true);
      // Distance from eye center stays constant (never cuts through the origin).
      expect(lookAt.distanceTo(pos)).toBeCloseTo(GAZE_PROJECTION_DIST, 4);
      expect(lookAt.y).toBeCloseTo(EYE_Y_POSITION, 4);
      if (Math.abs(lookAt.x) > GAZE_PROJECTION_DIST * 0.5) {
        sawSidewaysArc = true;
      }
    }

    expect(sawSidewaysArc).toBe(true);
    expect(lookAt.z).toBeCloseTo(GAZE_PROJECTION_DIST, 1);
    expect(lookAt.x).toBeCloseTo(0, 1);
  });
});
