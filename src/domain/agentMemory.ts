// Pure rolling long-term memory for AI agents. Keeps the latest 5 actions
// verbatim for short-term loop breaking while compacting evicted decisions,
// explored XZ bounds, and salient model notes into a bounded string (<= 400
// chars) that stays well within the billable /api/ai/decision budget.
import type { AIAction } from "./aiAction";

export const ACTION_MEMORY_LENGTH = 5;
export const MEMORY_SUMMARY_MAX_CHARS = 400;
const MAX_STORED_NOTES = 6;

export interface AgentMemoryState {
  lastActions: AIAction[];
  totalDecisions: number;
  evictedMovesForward: number;
  evictedMovesBackward: number;
  evictedTurnsLeft: number;
  evictedTurnsRight: number;
  evictedIdle: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  notes: string[];
}

export const createEmptyAgentMemory = (): AgentMemoryState => ({
  lastActions: [],
  totalDecisions: 0,
  evictedMovesForward: 0,
  evictedMovesBackward: 0,
  evictedTurnsLeft: 0,
  evictedTurnsRight: 0,
  evictedIdle: 0,
  minX: Infinity,
  maxX: -Infinity,
  minZ: Infinity,
  maxZ: -Infinity,
  notes: [],
});

const foldEvictedAction = (
  state: AgentMemoryState,
  action: AIAction,
): AgentMemoryState => {
  if (!action || action.type === "none") {
    return { ...state, evictedIdle: state.evictedIdle + 1 };
  }
  if (action.type === "move") {
    return action.direction === "forward"
      ? { ...state, evictedMovesForward: state.evictedMovesForward + 1 }
      : { ...state, evictedMovesBackward: state.evictedMovesBackward + 1 };
  }
  return action.direction === "left"
    ? { ...state, evictedTurnsLeft: state.evictedTurnsLeft + 1 }
    : { ...state, evictedTurnsRight: state.evictedTurnsRight + 1 };
};

const normalizeNote = (note: string): string =>
  note.replace(/\s+/g, " ").trim().slice(0, 140);

export const recordAgentDecision = (
  prev: AgentMemoryState | undefined,
  entry: {
    action: AIAction;
    position: readonly [number, number];
    memoryNote?: string | undefined;
  },
): AgentMemoryState => {
  let next: AgentMemoryState = prev
    ? { ...prev, notes: [...prev.notes] }
    : createEmptyAgentMemory();

  next.totalDecisions += 1;
  next.minX = Math.min(next.minX, Math.round(entry.position[0]));
  next.maxX = Math.max(next.maxX, Math.round(entry.position[0]));
  next.minZ = Math.min(next.minZ, Math.round(entry.position[1]));
  next.maxZ = Math.max(next.maxZ, Math.round(entry.position[1]));

  const combined = [...next.lastActions, entry.action];
  while (combined.length > ACTION_MEMORY_LENGTH) {
    const evicted = combined.shift()!;
    next = foldEvictedAction(next, evicted);
  }
  next.lastActions = combined;

  if (entry.memoryNote) {
    const cleaned = normalizeNote(entry.memoryNote);
    if (cleaned) {
      const deduped = next.notes.filter(
        (existing) => existing.toLowerCase() !== cleaned.toLowerCase(),
      );
      deduped.push(cleaned);
      next.notes = deduped.slice(-MAX_STORED_NOTES);
    }
  }

  return next;
};

export const formatAgentMemorySummary = (
  state: AgentMemoryState | undefined,
): string | undefined => {
  if (!state) return undefined;

  const parts: string[] = [];
  const evictedTotal =
    state.evictedMovesForward +
    state.evictedMovesBackward +
    state.evictedTurnsLeft +
    state.evictedTurnsRight +
    state.evictedIdle;

  if (evictedTotal > 0) {
    const counters: string[] = [];
    if (state.evictedMovesForward || state.evictedMovesBackward) {
      counters.push(
        `moves ${state.evictedMovesForward} fwd/${state.evictedMovesBackward} back`,
      );
    }
    if (state.evictedTurnsLeft || state.evictedTurnsRight) {
      counters.push(
        `turns ${state.evictedTurnsLeft} L/${state.evictedTurnsRight} R`,
      );
    }
    if (state.evictedIdle) {
      counters.push(`${state.evictedIdle} idle`);
    }
    parts.push(`Earlier (${evictedTotal}): ${counters.join(", ")}.`);
  }

  if (Number.isFinite(state.minX) && Number.isFinite(state.minZ)) {
    parts.push(
      `Visited x[${state.minX}..${state.maxX}], z[${state.minZ}..${state.maxZ}].`,
    );
  }

  const header = parts.join(" ");
  if (state.notes.length === 0) {
    return header ? header.slice(0, MEMORY_SUMMARY_MAX_CHARS) : undefined;
  }

  // Keep as many of the newest notes as fit inside the summary budget.
  const keptNotes: string[] = [];
  for (let i = state.notes.length - 1; i >= 0; i--) {
    const candidate = [state.notes[i], ...keptNotes];
    const notesBlock = `Notes: ${candidate.join("; ")}.`;
    const full = header ? `${header} ${notesBlock}` : notesBlock;
    if (full.length <= MEMORY_SUMMARY_MAX_CHARS) {
      keptNotes.unshift(state.notes[i]);
    } else {
      break;
    }
  }

  if (keptNotes.length > 0) {
    const notesBlock = `Notes: ${keptNotes.join("; ")}.`;
    return header ? `${header} ${notesBlock}` : notesBlock;
  }

  // If even the single newest note overflows with the header, truncate it.
  const newest = state.notes[state.notes.length - 1];
  const prefix = header ? `${header} Notes: ` : "Notes: ";
  const available = MEMORY_SUMMARY_MAX_CHARS - prefix.length - 1;
  if (available <= 12) return header.slice(0, MEMORY_SUMMARY_MAX_CHARS);
  return `${prefix}${newest.slice(0, available)}.`;
};
