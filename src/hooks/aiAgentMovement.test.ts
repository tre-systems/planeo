import { Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { EYE_Y_POSITION } from "@/domain/sceneConstants";

import { applyAgentAction, resolveAgentTarget } from "./aiAgentMovement";

describe("applyAgentAction", () => {
  it("moves forward along the horizontal forward vector and locks y to EYE_Y_POSITION", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(5, EYE_Y_POSITION, 0);

    const result = applyAgentAction(
      position,
      lookAt,
      { type: "move", direction: "forward", distance: 2 },
      10,
    );

    expect(result.position.x).toBeCloseTo(20, 9);
    expect(result.position.y).toBe(EYE_Y_POSITION);
    expect(result.position.z).toBeCloseTo(0, 9);
    expect(result.lookAt.x).toBeGreaterThan(result.position.x);
    expect(result.lookAt.y).toBeCloseTo(EYE_Y_POSITION, 9);
    expect(result.lookAt.z).toBeCloseTo(0, 9);
  });

  it("moves backward in the opposite direction of forward", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(5, EYE_Y_POSITION, 0);

    const result = applyAgentAction(
      position,
      lookAt,
      { type: "move", direction: "backward", distance: 2 },
      10,
    );

    expect(result.position.x).toBeCloseTo(-20, 9);
    expect(result.position.y).toBe(EYE_Y_POSITION);
    expect(result.lookAt.x).toBeGreaterThan(result.position.x);
  });

  it("stays strictly on the horizontal gallery plane even after a pitched gaze", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(10, EYE_Y_POSITION + 8, 0);

    const result = applyAgentAction(
      position,
      lookAt,
      { type: "move", direction: "forward", distance: 1 },
      10,
    );

    expect(result.position.x).toBeCloseTo(10, 9);
    expect(result.position.y).toBe(EYE_Y_POSITION);
    expect(result.lookAt.y).toBeCloseTo(EYE_Y_POSITION, 9);
  });

  it("scales the move distance by the distanceMultiplier", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(1, EYE_Y_POSITION, 0);

    const half = applyAgentAction(
      position,
      lookAt,
      { type: "move", direction: "forward", distance: 3 },
      1,
    );
    const scaled = applyAgentAction(
      position,
      lookAt,
      { type: "move", direction: "forward", distance: 3 },
      10,
    );

    expect(half.position.x).toBeCloseTo(3, 9);
    expect(scaled.position.x).toBeCloseTo(30, 9);
  });

  it("turns left (positive Y rotation) and right (negative Y rotation) up to 180 degrees", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(10, EYE_Y_POSITION, 0);

    const left90 = applyAgentAction(
      position,
      lookAt,
      { type: "turn", direction: "left", degrees: 90 },
      10,
    );
    expect(left90.position.x).toBe(0);
    expect(left90.lookAt.x).toBeCloseTo(0, 6);
    expect(left90.lookAt.z).toBeLessThan(0);

    const right180 = applyAgentAction(
      position,
      lookAt,
      { type: "turn", direction: "right", degrees: 180 },
      10,
    );
    expect(right180.lookAt.x).toBeLessThan(0);
    expect(right180.lookAt.z).toBeCloseTo(0, 6);
  });

  it("returns the pose unchanged for a none action", () => {
    const position = new Vector3(1, EYE_Y_POSITION, 2);
    const lookAt = new Vector3(4, EYE_Y_POSITION, 6);

    const result = applyAgentAction(position, lookAt, { type: "none" }, 10);

    expect(result.position.x).toBe(1);
    expect(result.position.y).toBe(EYE_Y_POSITION);
    expect(result.position.z).toBe(2);
    expect(result.lookAt.x).toBe(4);
    expect(result.lookAt.z).toBe(6);
  });

  it("does not mutate the input vectors and returns fresh instances", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(5, EYE_Y_POSITION, 0);

    const result = applyAgentAction(
      position,
      lookAt,
      { type: "move", direction: "forward", distance: 2 },
      10,
    );

    expect(position.x).toBe(0);
    expect(lookAt.x).toBe(5);
    expect(result.position).not.toBe(position);
    expect(result.lookAt).not.toBe(lookAt);
  });

  it("clamps moves at the gallery arena boundary and turns gaze inward", () => {
    const position = new Vector3(110, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(115, EYE_Y_POSITION, 0);

    const result = applyAgentAction(
      position,
      lookAt,
      { type: "move", direction: "forward", distance: 5 },
      10,
      120,
    );

    expect(Math.hypot(result.position.x, result.position.z)).toBeCloseTo(
      120,
      6,
    );
    expect(result.lookAt.x).toBeLessThan(result.position.x);
  });

  it("looks directly at a named agent, visitor, cube, or landmark in place", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 0);
    const lookAt = new Vector3(0, EYE_Y_POSITION, 10);
    const sceneContext = {
      selfId: "ai-agent-1",
      eyes: [
        { id: "ai-agent-1", name: "Orion", x: 0, z: 0 },
        { id: "ai-agent-2", name: "Nova", x: 40, z: 0 },
        { id: "user-1", name: "bob", x: -30, z: -20 },
      ],
      boxes: [{ id: "box_1", color: "#FFFF00", x: 0, z: -50 }],
    };

    const atNova = applyAgentAction(
      position,
      lookAt,
      { type: "lookAt", target: "Nova" },
      10,
      120,
      sceneContext,
    );
    expect(atNova.position.x).toBe(0);
    expect(atNova.position.z).toBe(0);
    expect(atNova.lookAt.x).toBeGreaterThan(10);
    expect(atNova.lookAt.z).toBeCloseTo(0, 6);

    const atObelisk = applyAgentAction(
      position,
      lookAt,
      { type: "lookAt", target: "North Obelisk" },
      10,
      120,
      sceneContext,
    );
    expect(atObelisk.lookAt.z).toBeLessThan(-10);
    // Looks slightly upward toward the North Obelisk crown.
    expect(atObelisk.lookAt.y).toBeGreaterThan(EYE_Y_POSITION);
  });

  it("approaches a target smoothly, stopping at a comfortable standoff distance", () => {
    const position = new Vector3(0, EYE_Y_POSITION, 40);
    const lookAt = new Vector3(0, EYE_Y_POSITION, 50);
    const sceneContext = {
      selfId: "ai-agent-1",
      eyes: [{ id: "ai-agent-3", name: "Vega", x: 0, z: -20 }],
      boxes: [{ id: "box_4", color: "#FF0000", x: 60, z: 40 }],
    };

    // Distance to Vega is 60; standoff is 26 -> travels 34 units to z = +6 and gazes at Vega (-20).
    const toVega = applyAgentAction(
      position,
      lookAt,
      { type: "approach", target: "Vega" },
      10,
      120,
      sceneContext,
    );
    expect(toVega.position.x).toBeCloseTo(0, 6);
    expect(toVega.position.z).toBeCloseTo(6, 5);
    expect(toVega.lookAt.z).toBeLessThan(toVega.position.z);

    // Approaches the red cube (distance 60, standoff 22 -> travels 38 units to x = 38).
    const toRedCube = applyAgentAction(
      position,
      lookAt,
      { type: "approach", target: "red cube" },
      10,
      120,
      sceneContext,
    );
    expect(toRedCube.position.x).toBeCloseTo(38, 5);
    expect(toRedCube.lookAt.x).toBeGreaterThan(toRedCube.position.x);
  });
});

describe("resolveAgentTarget", () => {
  it("resolves visitors, landmarks, and colored cubes case-insensitively", () => {
    const ctx = {
      selfId: "ai-agent-1",
      eyes: [{ id: "human-9", name: "Bob", x: 15, z: 25 }],
      boxes: [{ id: "box_2", color: "#00FF00", x: -12, z: -18 }],
    };
    expect(resolveAgentTarget("visitor", { x: 0, z: 0 }, ctx)).toMatchObject({
      x: 15,
      z: 25,
    });
    expect(
      resolveAgentTarget("east archway", { x: 0, z: 0 }, ctx),
    ).toMatchObject({
      x: 96,
      z: 0,
    });
    expect(resolveAgentTarget("green cube", { x: 0, z: 0 }, ctx)).toMatchObject(
      {
        x: -12,
        z: -18,
      },
    );
  });
});
