import { Vector3 } from "three";

import type { AIAction } from "@/domain/aiAction";
import { isAIAgentId } from "@/domain/aiAgent";
import { GALLERY_LANDMARKS } from "@/domain/landmarks";
import {
  ARENA_RADIUS,
  EYE_Y_POSITION,
  GROUND_Y_POSITION,
} from "@/domain/sceneConstants";

import { colorNameFromHex } from "./agentSpatialContext";

export interface AgentTargetEye {
  id: string;
  name?: string | undefined;
  x: number;
  z: number;
}

export interface AgentTargetBox {
  id: string;
  color: string;
  x: number;
  z: number;
}

export interface AgentSceneContext {
  selfId?: string | undefined;
  eyes?: readonly AgentTargetEye[] | undefined;
  boxes?: readonly AgentTargetBox[] | undefined;
}

interface ResolvedTarget {
  x: number;
  y: number;
  z: number;
  standoff: number;
}

const MAX_APPROACH_TRAVEL = 65;
const LOOK_PROJECTION_DIST = 18;
const EYE_STANDOFF = 26;
const BOX_STANDOFF = 22;
const PLINTH_STANDOFF = 22;
const LANDMARK_STANDOFF = 28;

const LANDMARK_FOCAL_Y: Record<string, number> = {
  "central-plinth": GROUND_Y_POSITION + 2.5,
  "north-obelisk": EYE_Y_POSITION + 11,
  "east-archway": EYE_Y_POSITION + 4.5,
  "west-spire": EYE_Y_POSITION + 7,
  "south-pillars": EYE_Y_POSITION + 3.5,
};

const LANDMARK_ALIASES: Record<string, readonly string[]> = {
  "central-plinth": ["central plinth", "plinth", "stage", "center", "centre"],
  "north-obelisk": ["north obelisk", "obelisk", "monolith", "north"],
  "east-archway": ["east archway", "archway", "arch", "portal", "east"],
  "west-spire": ["west spire", "spire", "beacon", "west"],
  "south-pillars": ["south pillars", "pillars", "pillar", "entrance", "south"],
};

// Resolves a semantic target name from an agent's `approach` or `lookAt`
// action against live eyeballs (agents & visitors), architectural landmarks,
// and colored art cubes. Pure and case-insensitive.
export const resolveAgentTarget = (
  rawTarget: string,
  fromPosition: { x: number; z: number },
  context?: AgentSceneContext,
): ResolvedTarget | null => {
  const query = rawTarget.trim().toLowerCase();
  if (!query) return null;

  const eyes = context?.eyes ?? [];
  const boxes = context?.boxes ?? [];

  // 1. Direct match against another agent or human visitor by name or id.
  let bestEye: { eye: AgentTargetEye; dist: number; exact: boolean } | null =
    null;
  for (const eye of eyes) {
    if (context?.selfId && eye.id === context.selfId) continue;
    const nameLower = (eye.name ?? "").trim().toLowerCase();
    const idLower = eye.id.toLowerCase();
    const exact = nameLower === query || idLower === query;
    const partial =
      exact ||
      (nameLower.length > 0 &&
        (query.includes(nameLower) || nameLower.includes(query))) ||
      (query.includes("visitor") && !isAIAgentId(eye.id)) ||
      (query.includes("human") && !isAIAgentId(eye.id));
    if (!partial) continue;
    const dist = Math.hypot(eye.x - fromPosition.x, eye.z - fromPosition.z);
    if (
      !bestEye ||
      (exact && !bestEye.exact) ||
      (exact === bestEye.exact && dist < bestEye.dist)
    ) {
      bestEye = { eye, dist, exact };
    }
  }
  if (bestEye) {
    return {
      x: bestEye.eye.x,
      y: EYE_Y_POSITION,
      z: bestEye.eye.z,
      standoff: EYE_STANDOFF,
    };
  }

  // 2. Architectural landmarks (Central Plinth, North Obelisk, East Archway, etc.).
  for (const lm of GALLERY_LANDMARKS) {
    const aliases = LANDMARK_ALIASES[lm.id] ?? [lm.name.toLowerCase()];
    if (
      lm.id === query ||
      lm.name.toLowerCase() === query ||
      aliases.some((alias) => query.includes(alias))
    ) {
      return {
        x: lm.x,
        y: LANDMARK_FOCAL_Y[lm.id] ?? EYE_Y_POSITION,
        z: lm.z,
        standoff:
          lm.id === "central-plinth" ? PLINTH_STANDOFF : LANDMARK_STANDOFF,
      };
    }
  }

  // 3. Colored art cubes ("red cube", "yellow", "blue box", or generic "cube").
  let bestBox: {
    box: AgentTargetBox;
    dist: number;
    colorMatch: boolean;
  } | null = null;
  const wantsAnyCube =
    query.includes("cube") ||
    query.includes("box") ||
    query.includes("painting") ||
    query.includes("art");
  for (const box of boxes) {
    const colorName = colorNameFromHex(box.color).toLowerCase();
    const colorMatch =
      colorName !== "colored" &&
      (query.includes(colorName) || colorName.includes(query));
    const idMatch = box.id.toLowerCase() === query;
    if (!colorMatch && !idMatch && !wantsAnyCube) continue;
    const dist = Math.hypot(box.x - fromPosition.x, box.z - fromPosition.z);
    const strong = colorMatch || idMatch;
    if (
      !bestBox ||
      (strong && !bestBox.colorMatch) ||
      (strong === bestBox.colorMatch && dist < bestBox.dist)
    ) {
      bestBox = { box, dist, colorMatch: strong };
    }
  }
  if (bestBox) {
    return {
      x: bestBox.box.x,
      y: GROUND_Y_POSITION + 5.5,
      z: bestBox.box.z,
      standoff: BOX_STANDOFF,
    };
  }

  return null;
};

const projectLookAt = (
  origin: Vector3,
  targetX: number,
  targetY: number,
  targetZ: number,
): Vector3 => {
  const dir = new Vector3(
    targetX - origin.x,
    targetY - origin.y,
    targetZ - origin.z,
  );
  if (dir.lengthSq() < 1e-6) {
    return origin.clone().add(new Vector3(0, 0, -LOOK_PROJECTION_DIST));
  }
  dir.normalize();
  // Clamp vertical pitch to ±22° so eyeballs never crane awkwardly straight up/down.
  dir.y = Math.max(-0.37, Math.min(0.37, dir.y));
  dir.normalize();
  return origin.clone().addScaledVector(dir, LOOK_PROJECTION_DIST);
};

// Pure movement math for an AI agent's eye. Given the agent's current pose
// (position + lookAt) and an action, returns the new pose as fresh Vector3s.
// The inputs are never mutated.
export const applyAgentAction = (
  position: Vector3,
  lookAt: Vector3,
  action: AIAction,
  distanceMultiplier: number,
  arenaRadius: number = ARENA_RADIUS,
  sceneContext?: AgentSceneContext,
): { position: Vector3; lookAt: Vector3 } => {
  const currentPosition = position.clone();
  currentPosition.y = EYE_Y_POSITION;
  const currentLookAt = lookAt.clone();
  let newPosition = currentPosition.clone();
  let newLookAt = currentLookAt.clone();

  // Horizontal forward unit vector so vertical gaze pitch never lifts the eye off its plane.
  const forwardVector = new Vector3(
    currentLookAt.x - currentPosition.x,
    0,
    currentLookAt.z - currentPosition.z,
  );
  if (forwardVector.lengthSq() < 1e-6) {
    forwardVector.set(0, 0, -1);
  } else {
    forwardVector.normalize();
  }

  if (action && action.type === "move") {
    const actualMoveDirection = forwardVector.clone();
    if (action.direction === "backward") {
      actualMoveDirection.negate();
    }
    const displacement = actualMoveDirection.multiplyScalar(
      action.distance * distanceMultiplier,
    );

    newPosition.copy(currentPosition).add(displacement);
    newPosition.y = EYE_Y_POSITION;

    const radialDist = Math.hypot(newPosition.x, newPosition.z);
    if (arenaRadius > 0 && radialDist > arenaRadius) {
      const scale = arenaRadius / radialDist;
      newPosition.x *= scale;
      newPosition.z *= scale;
      // Gently turn inward toward the gallery center when reaching the rim.
      const inward = new Vector3(-newPosition.x, 0, -newPosition.z).normalize();
      newLookAt = newPosition
        .clone()
        .addScaledVector(inward, LOOK_PROJECTION_DIST);
    } else {
      newLookAt = newPosition
        .clone()
        .addScaledVector(forwardVector, LOOK_PROJECTION_DIST);
    }
  } else if (action && action.type === "turn") {
    const angleRad = (action.degrees * Math.PI) / 180;
    const axis = new Vector3(0, 1, 0);
    const rotated = forwardVector.clone();
    if (action.direction === "left") {
      rotated.applyAxisAngle(axis, angleRad);
    } else {
      rotated.applyAxisAngle(axis, -angleRad);
    }
    newLookAt = currentPosition
      .clone()
      .addScaledVector(rotated, LOOK_PROJECTION_DIST);
    newPosition = currentPosition;
  } else if (
    action &&
    (action.type === "lookAt" || action.type === "approach")
  ) {
    const target = resolveAgentTarget(
      action.target,
      { x: currentPosition.x, z: currentPosition.z },
      sceneContext,
    );
    if (!target) {
      // Unrecognized target: turn gently left to scan the gallery instead of freezing.
      const fallbackDir = forwardVector
        .clone()
        .applyAxisAngle(new Vector3(0, 1, 0), (40 * Math.PI) / 180);
      newLookAt = currentPosition
        .clone()
        .addScaledVector(fallbackDir, LOOK_PROJECTION_DIST);
    } else if (action.type === "lookAt") {
      newLookAt = projectLookAt(currentPosition, target.x, target.y, target.z);
    } else {
      const dx = target.x - currentPosition.x;
      const dz = target.z - currentPosition.z;
      const dist = Math.hypot(dx, dz);
      if (dist > target.standoff + 1) {
        const travel = Math.min(MAX_APPROACH_TRAVEL, dist - target.standoff);
        const nx = dx / dist;
        const nz = dz / dist;
        newPosition.set(
          currentPosition.x + nx * travel,
          EYE_Y_POSITION,
          currentPosition.z + nz * travel,
        );
        const radialDist = Math.hypot(newPosition.x, newPosition.z);
        if (arenaRadius > 0 && radialDist > arenaRadius) {
          const scale = arenaRadius / radialDist;
          newPosition.x *= scale;
          newPosition.z *= scale;
        }
      }
      newLookAt = projectLookAt(newPosition, target.x, target.y, target.z);
    }
  }

  return { position: newPosition, lookAt: newLookAt };
};
