import { Vector3 } from "three";

import type { AIAction } from "@/domain/aiAction";
import { ARENA_RADIUS, EYE_Y_POSITION } from "@/domain/sceneConstants";

// Pure movement math for an AI agent's eye. Given the agent's current pose
// (position + lookAt) and an action, returns the new pose as fresh Vector3s.
// The inputs are never mutated.
//
// - `move` translates both position and lookAt along the forward vector
//   `(lookAt - position).normalize()` (negated for "backward") by
//   `distance * distanceMultiplier`, locks `position.y` to EYE_Y_POSITION, and
//   softly clamps XZ inside `arenaRadius` (turning gaze back toward the gallery
//   center if the agent hits the rim so it never wanders into empty void).
// - `turn` rotates `(lookAt - position)` about the Y axis by `±degrees`
//   (left = +, right = -) and sets `lookAt = position + rotated`, leaving
//   position unchanged.
// - any other action (`none`/null) leaves the pose unchanged.
export const applyAgentAction = (
  position: Vector3,
  lookAt: Vector3,
  action: AIAction,
  distanceMultiplier: number,
  arenaRadius: number = ARENA_RADIUS,
): { position: Vector3; lookAt: Vector3 } => {
  const currentPosition = position.clone();
  const currentLookAt = lookAt.clone();
  let newPosition = currentPosition.clone();
  const newLookAt = currentLookAt.clone();

  const forwardVector = new Vector3();
  forwardVector.subVectors(currentLookAt, currentPosition).normalize();

  if (action && action.type === "move") {
    const actualMoveDirection = forwardVector.clone();
    if (action.direction === "backward") {
      actualMoveDirection.negate();
    }
    const displacement = actualMoveDirection.multiplyScalar(
      action.distance * distanceMultiplier,
    );

    newPosition.copy(currentPosition).add(displacement);
    newLookAt.copy(currentLookAt).add(displacement);

    newPosition.y = EYE_Y_POSITION;

    const radialDist = Math.hypot(newPosition.x, newPosition.z);
    if (arenaRadius > 0 && radialDist > arenaRadius) {
      const lookDistance = Math.max(
        1,
        currentLookAt.distanceTo(currentPosition),
      );
      const scale = arenaRadius / radialDist;
      newPosition.x *= scale;
      newPosition.z *= scale;
      // Gently turn inward toward the gallery center when reaching the rim.
      const inward = new Vector3(-newPosition.x, 0, -newPosition.z).normalize();
      newLookAt.copy(newPosition).addScaledVector(inward, lookDistance);
    }
  } else if (action && action.type === "turn") {
    const angleRad = (action.degrees * Math.PI) / 180;
    const axis = new Vector3(0, 1, 0);
    const directionToLookAt = new Vector3().subVectors(
      currentLookAt,
      currentPosition,
    );
    if (action.direction === "left") {
      directionToLookAt.applyAxisAngle(axis, angleRad);
    } else if (action.direction === "right") {
      directionToLookAt.applyAxisAngle(axis, -angleRad);
    }
    newLookAt.addVectors(currentPosition, directionToLookAt);
    newPosition = currentPosition;
  }

  return { position: newPosition, lookAt: newLookAt };
};
