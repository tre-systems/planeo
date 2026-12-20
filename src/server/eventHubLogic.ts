// Pure logic for the EventHub Durable Object, split out so it can be unit-tested
// in a plain Node environment — this module must NOT import `cloudflare:workers`
// or anything that reads `process.env` at load. The DO (eventHub.ts) owns the
// stateful plumbing (subscribers, streams, broadcast, alarms) and calls these
// helpers. `now` is always passed in so the functions stay deterministic.

import { WIRE_FORMAT_VERSION, type Vec3 } from "../domain/common";
import { type AIAgent } from "../domain/config";
import { ARENA_RADIUS, GROUND_Y_POSITION } from "../domain/sceneConstants";

import type { BoxEventType } from "../domain/box";
import type {
  BoxHandoffSnapshot,
  EyeUpdateType,
  HostEventType,
} from "../domain/event";

export const BOX_COLORS = [
  "#FF0000",
  "#00FF00",
  "#0000FF",
  "#FFFF00",
  "#FF00FF",
  "#00FFFF",
  "#FFA500",
  "#FF69B4",
  "#39FF14",
  "#7D05EF",
  "#FDFD33",
  "#FF7F00",
];

const ZERO_VEC3: Vec3 = [0, 0, 0];

// Last-write-wins merge of an incoming eye update over the existing record:
// each absent field falls back to the stored value. Returns the complete
// message to store + broadcast, or null when there is still no position.
export const mergeEye = (
  existing: EyeUpdateType | undefined,
  incoming: {
    id: string;
    p?: Vec3 | undefined;
    l?: Vec3 | undefined;
    name?: string | undefined;
  },
  now: number,
): EyeUpdateType | null => {
  const newP = incoming.p ?? existing?.p;
  const newL = incoming.l ?? existing?.l;
  const newName = incoming.name ?? existing?.name;

  if (newP === undefined) return null;

  const msg: EyeUpdateType = {
    v: WIRE_FORMAT_VERSION,
    type: "eyeUpdate",
    id: incoming.id,
    t: now,
  };
  if (newP) msg.p = newP;
  if (newL) msg.l = newL;
  if (newName) msg.name = newName;
  return msg;
};

// Softly clamp a cube's XZ position inside the gallery arena and rescue cubes
// that fall below the physics floor so artwork never drifts off into void.
export const clampBoxPosition = (
  p: Vec3,
  arenaRadius: number = ARENA_RADIUS,
): Vec3 => {
  let [x, y, z] = p;
  const dist = Math.hypot(x, z);
  if (dist > arenaRadius && dist > 0) {
    const scale = arenaRadius / dist;
    x = Math.round(x * scale * 100) / 100;
    z = Math.round(z * scale * 100) / 100;
  }
  if (y < GROUND_Y_POSITION - 5) {
    y = 5;
  }
  return [x, y, z];
};

// Last-write-wins merge of a box pose/velocity update. A box's color is set at
// init and preserved here; an update for an unknown box (no existing color) is
// dropped.
export const mergeBox = (
  existing: BoxEventType | undefined,
  incoming: {
    id: string;
    p?: Vec3 | undefined;
    o?: Vec3 | undefined;
    lv?: Vec3 | undefined;
    av?: Vec3 | undefined;
  },
  now: number,
): BoxEventType | null => {
  const rawP = incoming.p ?? existing?.p;
  const newO = incoming.o ?? existing?.o;
  const newLv = incoming.lv ?? existing?.lv;
  const newAv = incoming.av ?? existing?.av;

  if (rawP === undefined || newO === undefined || !existing?.c) return null;

  const newP = clampBoxPosition(rawP);

  const merged: BoxEventType = {
    v: WIRE_FORMAT_VERSION,
    type: "box",
    id: incoming.id,
    p: newP,
    o: newO,
    c: existing.c,
    t: now,
  };
  if (newLv !== undefined) merged.lv = newLv;
  if (newAv !== undefined) merged.av = newAv;
  return merged;
};

// Build a `host` event carrying the latest box poses and velocities (for
// seamless dynamic-physics handoff) plus the authoritative agent roster.
export const buildHostEvent = (
  hostId: string,
  boxes: Map<string, BoxEventType>,
  agents: AIAgent[],
): HostEventType => {
  const event: HostEventType = {
    v: WIRE_FORMAT_VERSION,
    type: "host",
    hostId,
    agents,
  };
  if (boxes.size > 0) {
    const snapshots: Record<string, BoxHandoffSnapshot> = {};
    for (const [id, box] of boxes) {
      snapshots[id] = {
        p: box.p,
        o: box.o,
        lv: box.lv ?? ZERO_VEC3,
        av: box.av ?? ZERO_VEC3,
      };
    }
    event.boxes = snapshots;
  }
  return event;
};

// Eyes whose last update is older than maxAge — the purge set.
// Persistent AI agents (protectedIds) are exempt so Orion & Nova remain in the
// world when the simulation is paused, idle, or empty.
export const findStaleEyeIds = (
  eyes: Map<string, EyeUpdateType>,
  now: number,
  maxAge: number,
  protectedIds?: ReadonlySet<string>,
): string[] => {
  const stale: string[] = [];
  for (const [id, eye] of eyes) {
    if (protectedIds?.has(id)) continue;
    if (now - eye.t > maxAge) stale.push(id);
  }
  return stale;
};

export interface HostCandidate {
  clientId: string;
  active: boolean;
  aiReady?: boolean | undefined;
  connectedAt?: number | undefined;
}

// 3-tier deterministic simulation host election (sorted by connectedAt so order
// survives Durable Object WebSocket hibernation wakeups):
//   1. Oldest active, foreground/unpaused client (`active && aiReady !== false`)
//   2. Oldest active client (even if idle/hidden, so physics never stops)
//   3. Oldest connected client (still on StartOverlay)
// Also accepts plain string ids for legacy callers/tests.
export const pickHost = (
  candidates: Iterable<string | HostCandidate>,
): string | undefined => {
  const normalized: HostCandidate[] = [];
  let index = 0;
  for (const item of candidates) {
    if (typeof item === "string") {
      return item;
    }
    normalized.push({
      ...item,
      connectedAt: item.connectedAt ?? index,
    });
    index += 1;
  }
  if (normalized.length === 0) return undefined;
  normalized.sort((a, b) => (a.connectedAt ?? 0) - (b.connectedAt ?? 0));

  let firstActive: string | undefined;
  for (const item of normalized) {
    if (item.active && item.aiReady !== false) return item.clientId;
    if (item.active && firstActive === undefined) firstActive = item.clientId;
  }
  return firstActive ?? normalized[0].clientId;
};

// Maximum number of recent chat messages persisted in DO SQLite and replayed
// to newly joining viewers so latecomers see the live conversation context.
export const MAX_PERSISTED_CHAT_MESSAGES = 20;

// The initial box layout: `numberOfBoxes` cubes spread along the X axis, each
// taking the next color from the palette (cycled).
export const buildInitialBoxes = (
  numberOfBoxes: number,
  now: number,
): BoxEventType[] => {
  const boxes: BoxEventType[] = [];
  for (let i = 0; i < numberOfBoxes; i++) {
    boxes.push({
      v: WIRE_FORMAT_VERSION,
      type: "box",
      id: `box_${i + 1}`,
      p: [i * 15 - (numberOfBoxes - 1) * 7.5, 5, -20],
      o: [0, 0, 0],
      c: BOX_COLORS[i % BOX_COLORS.length],
      t: now,
    });
  }
  return boxes;
};

// Starting eye positions for configured agents arranged in an arc facing the
// art gallery at (0, eyeY, -20) so all agents immediately see cubes and each
// other on join instead of staring past the gallery into outer void.
const AGENT_SEED_POSITIONS: ReadonlyArray<readonly [number, number]> = [
  [24, 14], // Orion (east wing)
  [-26, 14], // Nova (west wing)
  [0, 34], // Vega (south center)
];

export const buildAgentSeedEyes = (
  agents: AIAgent[],
  totalAgents: number,
  eyeY: number,
  now: number,
): EyeUpdateType[] =>
  agents.slice(0, totalAgents).map((agent, index) => {
    const preset = AGENT_SEED_POSITIONS[index];
    const [x, z] = preset
      ? preset
      : [20 * (index + 1) * (index % 2 === 0 ? 1 : -1), 20];
    // Aim 10 units from spawn toward the gallery center (0, eyeY, -20).
    const dx = -x;
    const dz = -20 - z;
    const dist = Math.hypot(dx, dz) || 1;
    const lookX = Math.round((x + (dx / dist) * 10) * 100) / 100;
    const lookZ = Math.round((z + (dz / dist) * 10) * 100) / 100;
    return {
      v: WIRE_FORMAT_VERSION,
      type: "eyeUpdate",
      id: agent.id,
      p: [x, eyeY, z],
      l: [lookX, eyeY, lookZ],
      name: agent.displayName,
      t: now,
    };
  });

// Align daily Neuron & call ceilings with Cloudflare Workers AI's 00:00 UTC reset.
export const startOfUtcDay = (nowMs: number): number => {
  const date = new Date(nowMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
};
