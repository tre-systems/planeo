import { afterEach, describe, expect, it } from "vitest";

import { resolveAiProvider } from "./ai";
import {
  ESTIMATED_VISION_NEURONS,
  calculateWorkersAiNeurons,
  extractWorkersAiText,
  isWorkersAiAvailable,
  parseAndNormalizeDecisionJson,
} from "./workersAI";

const envRecord = process.env as Record<string, string | undefined>;
const originalGeminiKey = envRecord["GOOGLE_AI_API_KEY"];
const originalAiProvider = envRecord["AI_PROVIDER"];

afterEach(() => {
  if (originalGeminiKey === undefined) delete envRecord["GOOGLE_AI_API_KEY"];
  else envRecord["GOOGLE_AI_API_KEY"] = originalGeminiKey;
  if (originalAiProvider === undefined) delete envRecord["AI_PROVIDER"];
  else envRecord["AI_PROVIDER"] = originalAiProvider;
});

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

  it("parses and normalizes Gemma 4 JSON quirks while preserving strict validation", () => {
    const fenced =
      '```json\n{"chatMessage": "null", "memoryNote": "Saw Starry Night on cube", "action": {"type": "turn", "direction": "right", "degrees": 90}}\n```';
    expect(parseAndNormalizeDecisionJson(fenced)).toEqual({
      memoryNote: "Saw Starry Night on cube",
      action: { type: "turn", direction: "right", degrees: 45 },
    });

    const moveOutOfRange = JSON.stringify({
      chatMessage: "Moving closer to the painting.",
      memoryNote: "null",
      action: { type: "move", direction: "forward", distance: 12 },
    });
    expect(parseAndNormalizeDecisionJson(moveOutOfRange)).toEqual({
      chatMessage: "Moving closer to the painting.",
      action: { type: "move", direction: "forward", distance: 5 },
    });

    const amountAction = JSON.stringify({
      chatMessage: "Turning toward the bright blue cube.",
      memoryNote: "Blue cube near the grid edge.",
      action: { type: "turn", direction: "right", amount: 30 },
    });
    expect(parseAndNormalizeDecisionJson(amountAction)).toEqual({
      chatMessage: "Turning toward the bright blue cube.",
      memoryNote: "Blue cube near the grid edge.",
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

describe("resolveAiProvider isolation", () => {
  it("isolates public free-tier strictly to Workers AI even when GOOGLE_AI_API_KEY is set", () => {
    process.env["GOOGLE_AI_API_KEY"] = "AIza-paid-owner-key";
    const fakeAi = { run: async () => ({}) } as unknown as Ai;

    expect(resolveAiProvider({ AI: fakeAi }, { mode: "free-tier" })).toBe(
      "workers-ai",
    );
    // Crucial: if Workers AI is disabled/unbound, free-tier MUST NOT fall back
    // to paid GOOGLE_AI_API_KEY.
    expect(
      resolveAiProvider(
        { AI: fakeAi, AI_WORKERS_AI_DISABLED: "true" },
        { mode: "free-tier" },
      ),
    ).toBeNull();
    expect(resolveAiProvider({}, { mode: "free-tier" })).toBeNull();
  });

  it("routes BYOK to Gemini and lets owners pick Workers AI or Gemini", () => {
    process.env["GOOGLE_AI_API_KEY"] = "AIza-paid-owner-key";
    const fakeAi = { run: async () => ({}) } as unknown as Ai;

    expect(
      resolveAiProvider(
        { AI: fakeAi },
        { mode: "byok", byokApiKey: "visitor" },
      ),
    ).toBe("gemini");
    expect(resolveAiProvider({ AI: fakeAi }, { mode: "owner" })).toBe(
      "workers-ai",
    );
    expect(
      resolveAiProvider(
        { AI: fakeAi, AI_PROVIDER: "gemini" },
        { mode: "owner" },
      ),
    ).toBe("gemini");
    expect(resolveAiProvider({}, { mode: "owner" })).toBe("gemini");
    expect(resolveAiProvider({ AI: fakeAi }, { mode: "denied" })).toBeNull();
  });
});
