// Pure spatial-radar builder giving each AI agent concise relative bearings
// and distances (in move-action grid squares, 1 sq = 10 world units) to other
// agents, nearby human visitors, and art cubes so they can intentionally seek
// each other out and greet visitors instead of wandering into empty void.
import { isAIAgentId } from "@/domain/aiAgent";
import { findPlinthBox, GALLERY_LANDMARKS } from "@/domain/landmarks";
import { ARENA_RADIUS } from "@/domain/sceneConstants";

const MAX_SUMMARY_CHARS = 580;
const WORLD_UNITS_PER_SQUARE = 10;

const HEX_COLOR_NAMES: Record<string, string> = {
  "#ff0000": "red",
  "#00ff00": "green",
  "#0000ff": "blue",
  "#ffff00": "yellow",
  "#ff00ff": "magenta",
  "#00ffff": "cyan",
  "#ffa500": "orange",
  "#ff69b4": "pink",
  "#39ff14": "lime",
  "#7d05ef": "violet",
  "#fdfd33": "bright yellow",
  "#ff7f00": "amber",
};

export const colorNameFromHex = (hex: string): string =>
  HEX_COLOR_NAMES[hex.trim().toLowerCase()] ?? "colored";

export const relativeDirectionLabel = (
  forwardX: number,
  forwardZ: number,
  targetDx: number,
  targetDz: number,
): string => {
  const fLen = Math.hypot(forwardX, forwardZ);
  if (fLen < 1e-6) return "nearby";
  const fx = forwardX / fLen;
  const fz = forwardZ / fLen;
  // Right-handed Y-up: turning left (+Y) maps +X -> -Z, so right = (-fz, fx).
  const forwardDot = targetDx * fx + targetDz * fz;
  const rightDot = targetDx * -fz + targetDz * fx;
  const angleDeg = (Math.atan2(rightDot, forwardDot) * 180) / Math.PI;

  if (angleDeg >= -22.5 && angleDeg <= 22.5) return "ahead";
  if (angleDeg > 22.5 && angleDeg <= 67.5) return "ahead-right";
  if (angleDeg > 67.5 && angleDeg <= 112.5) return "right";
  if (angleDeg > 112.5 && angleDeg <= 157.5) return "behind-right";
  if (angleDeg < -22.5 && angleDeg >= -67.5) return "ahead-left";
  if (angleDeg < -67.5 && angleDeg >= -112.5) return "left";
  if (angleDeg < -112.5 && angleDeg >= -157.5) return "behind-left";
  return "behind";
};

export interface SpatialEyeInput {
  id: string;
  name?: string | undefined;
  x: number;
  z: number;
}

export interface SpatialBoxInput {
  id: string;
  color: string;
  x: number;
  z: number;
}

export interface SpatialRadarInput {
  selfId: string;
  position: readonly [number, number];
  lookAt: readonly [number, number];
  eyes: readonly SpatialEyeInput[];
  boxes: readonly SpatialBoxInput[];
  arenaRadius?: number | undefined;
}

const formatSquares = (worldDist: number): string => {
  const sq = Math.max(
    0.5,
    Math.round((worldDist / WORLD_UNITS_PER_SQUARE) * 2) / 2,
  );
  return Number.isInteger(sq) ? `${sq} sq` : `${sq.toFixed(1)} sq`;
};

export const buildSpatialRadarSummary = (
  input: SpatialRadarInput,
): string | undefined => {
  const [px, pz] = input.position;
  const fx = input.lookAt[0] - px;
  const fz = input.lookAt[1] - pz;
  const arenaRadius = input.arenaRadius ?? ARENA_RADIUS;

  const otherAgents: Array<{ label: string; dist: number }> = [];
  const visitors: Array<{ label: string; dist: number }> = [];

  for (const eye of input.eyes) {
    if (eye.id === input.selfId) continue;
    const dx = eye.x - px;
    const dz = eye.z - pz;
    const dist = Math.hypot(dx, dz);
    const dir = relativeDirectionLabel(fx, fz, dx, dz);
    const displayName = (eye.name || eye.id).slice(0, 20);
    if (isAIAgentId(eye.id)) {
      otherAgents.push({
        label: `${displayName} (agent) ${formatSquares(dist)} ${dir}`,
        dist,
      });
    } else {
      visitors.push({
        label: `${displayName} (visitor) ${formatSquares(dist)} ${dir}`,
        dist,
      });
    }
  }

  otherAgents.sort((a, b) => a.dist - b.dist);
  visitors.sort((a, b) => a.dist - b.dist);

  const cubes = input.boxes
    .map((box) => {
      const dx = box.x - px;
      const dz = box.z - pz;
      const dist = Math.hypot(dx, dz);
      const dir = relativeDirectionLabel(fx, fz, dx, dz);
      return {
        label: `${colorNameFromHex(box.color)} cube ${formatSquares(dist)} ${dir}`,
        dist,
      };
    })
    .sort((a, b) => a.dist - b.dist);

  const items: string[] = [
    ...otherAgents.slice(0, 3).map((e) => e.label),
    ...visitors.slice(0, 2).map((e) => e.label),
    ...cubes.slice(0, 3).map((c) => c.label),
  ];

  // Report Central Plinth showcase status so agents know whether a cube is
  // currently illuminated on the stage or if the stage is open to curate.
  const plinthDist = Math.hypot(px, pz);
  const plinthDir = relativeDirectionLabel(fx, fz, -px, -pz);
  const plinthBox = findPlinthBox(input.boxes);
  const plinthLabel = plinthBox
    ? `Central Plinth (${formatSquares(plinthDist)} ${plinthDir}) showcasing ${colorNameFromHex(plinthBox.color)} cube`
    : `Central Plinth (${formatSquares(plinthDist)} ${plinthDir}) empty`;
  items.push(plinthLabel);

  // Include the nearest perimeter architectural landmark so agents have clear
  // destinations to explore and discuss beyond the cubes.
  let nearestLandmark: { name: string; dist: number; dir: string } | null =
    null;
  for (const lm of GALLERY_LANDMARKS) {
    if (lm.id === "central-plinth") continue;
    const dx = lm.x - px;
    const dz = lm.z - pz;
    const dist = Math.hypot(dx, dz);
    if (!nearestLandmark || dist < nearestLandmark.dist) {
      nearestLandmark = {
        name: lm.name,
        dist,
        dir: relativeDirectionLabel(fx, fz, dx, dz),
      };
    }
  }
  if (nearestLandmark) {
    items.push(
      `${nearestLandmark.name} ${formatSquares(nearestLandmark.dist)} ${nearestLandmark.dir}`,
    );
  }

  if (arenaRadius > 0 && plinthDist > arenaRadius * 0.78) {
    items.push(
      `gallery center ${formatSquares(plinthDist)} ${plinthDir} (near rim)`,
    );
  }

  if (items.length === 0) return undefined;

  let summary = "";
  for (const item of items) {
    const candidate = summary ? `${summary}; ${item}` : item;
    if (candidate.length + 1 <= MAX_SUMMARY_CHARS) {
      summary = candidate;
    } else {
      break;
    }
  }
  return summary ? `${summary}.` : undefined;
};
