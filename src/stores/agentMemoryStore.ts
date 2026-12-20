// In-memory rolling agent memory shared between useAIAgentController (which
// writes decisions/notes) and useAiChat (which reads memorySummary so text
// replies remember what the agent explored). Read via getState() — never
// subscribed to in React components.
import { create } from "zustand";

import {
  recordAgentDecision,
  formatAgentMemorySummary,
  type AgentMemoryState,
} from "@/domain/agentMemory";
import type { AIAction } from "@/domain/aiAction";
import { exposeStoreForDebug } from "@/lib/exposeStore";

interface AgentMemoryStoreState {
  memories: Record<string, AgentMemoryState>;
  recordDecision: (
    agentId: string,
    action: AIAction,
    position: readonly [number, number],
    memoryNote?: string | undefined,
  ) => AgentMemoryState;
  hydrateAgentMemory: (agentId: string, memory: AgentMemoryState) => void;
  getSelfMemory: (agentId: string) => {
    lastActions: AIAction[];
    memorySummary?: string | undefined;
  };
  reset: () => void;
}

export const useAgentMemoryStore = create<AgentMemoryStoreState>()(
  (set, get) => ({
    memories: {},
    recordDecision: (agentId, action, position, memoryNote) => {
      const updated = recordAgentDecision(get().memories[agentId], {
        action,
        position,
        memoryNote,
      });
      set((state) => ({
        memories: {
          ...state.memories,
          [agentId]: updated,
        },
      }));
      return updated;
    },
    hydrateAgentMemory: (agentId, memory) => {
      set((state) => {
        const current = state.memories[agentId];
        // Ignore older snapshots out of order, while accepting equal/newer
        // persisted state from EventHub on join or Host handoff.
        if (current && current.totalDecisions > memory.totalDecisions) {
          return state;
        }
        return {
          memories: {
            ...state.memories,
            [agentId]: memory,
          },
        };
      });
    },
    getSelfMemory: (agentId) => {
      const mem = get().memories[agentId];
      if (!mem) return { lastActions: [] };
      const summary = formatAgentMemorySummary(mem);
      return summary
        ? { lastActions: mem.lastActions, memorySummary: summary }
        : { lastActions: mem.lastActions };
    },
    reset: () => set({ memories: {} }),
  }),
);

exposeStoreForDebug("__agentMemoryStore", useAgentMemoryStore);
