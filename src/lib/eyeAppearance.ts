// Pure visual & naming helpers for eyeballs (human visitors vs AI agents).
import { isAIAgentId } from "@/domain/aiAgent";
import { EYE_Y_POSITION } from "@/domain/sceneConstants";

export type RgbTuple = [number, number, number];

const DISPLAY_NAME_STORAGE_KEY = "planeo.displayName";
export const MAX_DISPLAY_NAME_LENGTH = 20;

const HUMAN_IRIS_PALETTE: readonly RgbTuple[] = [
  [1.0, 0.86, 0.68], // warm amber
  [1.0, 0.78, 0.78], // soft coral
  [0.76, 0.9, 1.0], // sky tint
  [0.82, 1.0, 0.8], // pale mint
  [1.0, 0.82, 0.94], // soft rose
  [1.0, 0.96, 0.72], // pale gold
];

const hashId = (id: string): number => {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
};

// Distinct subtle shader tints so Orion, Nova, Vega, and human visitors are
// visually distinguishable both in 3D and inside the agents' POV captures.
export const getEyeIrisTint = (id: string): RgbTuple => {
  if (id === "ai-agent-1") return [0.78, 0.96, 1.0]; // Orion: cool cyan
  if (id === "ai-agent-2") return [0.92, 0.8, 1.0]; // Nova: soft violet
  if (id === "ai-agent-3") return [0.72, 1.0, 0.86]; // Vega: warm emerald
  if (isAIAgentId(id)) return [0.78, 1.0, 0.9]; // other configured AI agents
  return HUMAN_IRIS_PALETTE[hashId(id) % HUMAN_IRIS_PALETTE.length];
};

export const getEyeLabelColor = (id: string): string => {
  if (id === "ai-agent-1") return "#7dd3fc";
  if (id === "ai-agent-2") return "#d8b4fe";
  if (id === "ai-agent-3") return "#6ee7b7";
  if (isAIAgentId(id)) return "#6ee7b7";
  return "#fde68a";
};

export const sanitizeDisplayName = (
  raw: string,
  fallbackId: string,
): string => {
  // Strip ASCII control chars, collapse whitespace, and cap length.
  const cleaned = [...raw]
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DISPLAY_NAME_LENGTH);
  return cleaned || fallbackId;
};

export const readSavedDisplayName = (): string => {
  try {
    if (typeof sessionStorage === "undefined") return "";
    return sessionStorage.getItem(DISPLAY_NAME_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
};

export const writeSavedDisplayName = (name: string): void => {
  try {
    if (typeof sessionStorage === "undefined") return;
    const trimmed = name.trim();
    if (trimmed) sessionStorage.setItem(DISPLAY_NAME_STORAGE_KEY, trimmed);
    else sessionStorage.removeItem(DISPLAY_NAME_STORAGE_KEY);
  } catch {
    // Ignore restricted storage contexts.
  }
};

// Spread joining visitors across a 5×3 arrival gallery around (48, y, 120)
// using 18-unit steps (> 2 * EYE_RADIUS = 16) so concurrent visitors never
// overlap inside each other's spheres while facing the cubes and agents down -Z.
const SPAWN_BASE_X = 48;
const SPAWN_BASE_Z = 120;
const SPAWN_STEP = 18;

export const getPlayerSpawnPosition = (
  id: string,
): [number, number, number] => {
  const h = hashId(id);
  const slotX = ((h % 5) - 2) * SPAWN_STEP; // -36 .. +36 in 18-unit steps
  const slotZ = ((Math.floor(h / 5) % 3) - 1) * SPAWN_STEP; // -18, 0, +18
  return [SPAWN_BASE_X + slotX, EYE_Y_POSITION, SPAWN_BASE_Z + slotZ];
};
