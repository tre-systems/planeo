import { describe, expect, it } from "vitest";

import {
  ACTION_MEMORY_LENGTH,
  AgentMemoryStateSchema,
  MEMORY_SUMMARY_MAX_CHARS,
  createEmptyAgentMemory,
  formatAgentMemorySummary,
  recordAgentDecision,
} from "./agentMemory";

describe("agentMemory", () => {
  it("keeps only the latest 5 actions verbatim and folds evicted ones into counters", () => {
    let mem = recordAgentDecision(undefined, {
      action: { type: "move", direction: "forward", distance: 2 },
      position: [0, 0],
    });
    mem = recordAgentDecision(mem, {
      action: { type: "turn", direction: "left", degrees: 20 },
      position: [10, 5],
    });
    mem = recordAgentDecision(mem, {
      action: { type: "move", direction: "backward", distance: 1 },
      position: [-4, 12],
    });
    mem = recordAgentDecision(mem, {
      action: { type: "turn", direction: "right", degrees: 15 },
      position: [3, -2],
    });
    mem = recordAgentDecision(mem, {
      action: { type: "none" },
      position: [3, -2],
    });
    expect(mem.lastActions).toHaveLength(ACTION_MEMORY_LENGTH);
    expect(mem.evictedMovesForward).toBe(0);

    mem = recordAgentDecision(mem, {
      action: { type: "move", direction: "forward", distance: 1 },
      position: [8, -2],
    });
    expect(mem.lastActions).toHaveLength(ACTION_MEMORY_LENGTH);
    expect(mem.evictedMovesForward).toBe(1);
    const summary = formatAgentMemorySummary(mem);
    expect(summary).toContain("Earlier (1): moves 1 fwd/0 back.");
    expect(summary).toContain("Visited x[-4..10], z[-2..12].");
  });

  it("deduplicates notes case-insensitively and caps summary length at 400 chars", () => {
    let mem = undefined;
    for (let i = 0; i < 8; i++) {
      mem = recordAgentDecision(mem, {
        action: { type: "none" },
        position: [i * 5, -i * 3],
        memoryNote: `Saw landmark cube ${i} with a very detailed painting description that stretches memory capacity`,
      });
    }
    mem = recordAgentDecision(mem, {
      action: { type: "none" },
      position: [0, 0],
      memoryNote: "saw red cube",
    });
    mem = recordAgentDecision(mem, {
      action: { type: "none" },
      position: [0, 0],
      memoryNote: "  SAW   RED CUBE  ",
    });

    expect(
      mem.notes.filter((n) => n.toLowerCase() === "saw red cube"),
    ).toHaveLength(1);
    const summary = formatAgentMemorySummary(mem);
    expect(summary).toBeDefined();
    expect(summary!.length).toBeLessThanOrEqual(MEMORY_SUMMARY_MAX_CHARS);
    expect(summary).toContain("SAW RED CUBE");
  });

  it("returns undefined for empty memory", () => {
    expect(formatAgentMemorySummary(undefined)).toBeUndefined();
  });

  it("round-trips cleanly through JSON and AgentMemoryStateSchema", () => {
    const emptyRoundTrip = AgentMemoryStateSchema.parse(
      JSON.parse(JSON.stringify(createEmptyAgentMemory())),
    );
    expect(emptyRoundTrip).toEqual(createEmptyAgentMemory());

    const populated = recordAgentDecision(undefined, {
      action: { type: "move", direction: "forward", distance: 3 },
      position: [12, -24],
      memoryNote: "Spotted Van Gogh painting on blue cube",
      currentGoal: "Push blue cube onto Central Plinth",
    });
    expect(populated.currentGoal).toBe("Push blue cube onto Central Plinth");
    const keptGoal = recordAgentDecision(populated, {
      action: { type: "turn", direction: "left", degrees: 20 },
      position: [12, -24],
    });
    expect(keptGoal.currentGoal).toBe("Push blue cube onto Central Plinth");
    const parsed = AgentMemoryStateSchema.parse(
      JSON.parse(JSON.stringify(keptGoal)),
    );
    expect(parsed).toEqual(keptGoal);
  });
});
