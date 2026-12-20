import { describe, expect, it } from "vitest";

import { resolveAiProvider } from "./ai";
import {
  ESTIMATED_VISION_NEURONS,
  calculateWorkersAiNeurons,
  extractWorkersAiText,
  isWorkersAiAvailable,
  parseAndNormalizeDecisionJson,
} from "./workersAI";

describe("workersAI helpers", () => {
  it("prefers exact usage.neurons, then computes from token counts, then falls back", () => {
    expect(
      calculateWorkersAiNeurons(
        { prompt_tokens: 394, completion_tokens: 38, neurons: 4.618 },
        ESTIMATED_VISION_NEURONS,
      ),
    ).toBeCloseTo(4.618, 3);

    expect(
      calculateWorkersAiNeurons(
        { prompt_tokens: 500, completion_tokens: 100 },
        ESTIMATED_VISION_NEURONS,
      ),
    ).toBeCloseTo((500 * 9091 + 100 * 27273) / 1_000_000, 4);

    expect(calculateWorkersAiNeurons(undefined, ESTIMATED_VISION_NEURONS)).toBe(
      ESTIMATED_VISION_NEURONS,
    );
  });

  it("extracts text from OpenAI choices or legacy response shapes", () => {
    expect(
      extractWorkersAiText({
        choices: [{ message: { content: "  hello world  " } }],
      }),
    ).toBe("hello world");
    expect(extractWorkersAiText({ response: "legacy reply" })).toBe(
      "legacy reply",
    );
    expect(
      extractWorkersAiText({ choices: [{ message: { content: null } }] }),
    ).toBeUndefined();
  });

  it("parses and normalizes Gemma 4 JSON quirks including currentGoal", () => {
    const fenced =
      '```json\n{"chatMessage": "null", "memoryNote": "Saw Starry Night on cube", "currentGoal": "Inspect the North Obelisk", "action": {"type": "turn", "direction": "right", "degrees": 90}}\n```';
    expect(parseAndNormalizeDecisionJson(fenced)).toEqual({
      memoryNote: "Saw Starry Night on cube",
      currentGoal: "Inspect the North Obelisk",
      action: { type: "turn", direction: "right", degrees: 45 },
    });

    const moveOutOfRange = JSON.stringify({
      chatMessage: "Moving closer to the painting.",
      memoryNote: "null",
      currentGoal: "",
      action: { type: "move", direction: "forward", distance: 12 },
    });
    expect(parseAndNormalizeDecisionJson(moveOutOfRange)).toEqual({
      chatMessage: "Moving closer to the painting.",
      action: { type: "move", direction: "forward", distance: 5 },
    });

    const amountAction = JSON.stringify({
      chatMessage: "Turning toward the bright blue cube.",
      memoryNote: "Blue cube near the grid edge.",
      currentGoal: "Push blue cube to Central Plinth",
      action: { type: "turn", direction: "right", amount: 30 },
    });
    expect(parseAndNormalizeDecisionJson(amountAction)).toEqual({
      chatMessage: "Turning toward the bright blue cube.",
      memoryNote: "Blue cube near the grid edge.",
      currentGoal: "Push blue cube to Central Plinth",
      action: { type: "turn", direction: "right", degrees: 30 },
    });

    expect(parseAndNormalizeDecisionJson("not json at all")).toBeUndefined();
    expect(
      parseAndNormalizeDecisionJson(
        JSON.stringify({ action: { type: "fly" } }),
      ),
    ).toBeUndefined();
  });

  it("detects Workers AI availability and respects the local disable flag", () => {
    const fakeAi = { run: async () => ({}) } as unknown as Ai;
    expect(isWorkersAiAvailable({ AI: fakeAi })).toBe(true);
    expect(isWorkersAiAvailable({})).toBe(false);
    expect(
      isWorkersAiAvailable({ AI: fakeAi, AI_WORKERS_AI_DISABLED: "true" }),
    ).toBe(false);
  });
});

describe("resolveAiProvider", () => {
  it("routes all authorized modes strictly to Workers AI when bound", () => {
    const fakeAi = { run: async () => ({}) } as unknown as Ai;

    expect(resolveAiProvider({ AI: fakeAi }, { mode: "free-tier" })).toBe(
      "workers-ai",
    );
    expect(resolveAiProvider({ AI: fakeAi }, { mode: "owner" })).toBe(
      "workers-ai",
    );
    expect(resolveAiProvider({ AI: fakeAi }, { mode: "open" })).toBe(
      "workers-ai",
    );
    expect(resolveAiProvider({ AI: fakeAi }, { mode: "denied" })).toBeNull();
    expect(
      resolveAiProvider(
        { AI: fakeAi, AI_WORKERS_AI_DISABLED: "true" },
        { mode: "free-tier" },
      ),
    ).toBeNull();
    expect(resolveAiProvider({}, { mode: "owner" })).toBeNull();
  });
});
