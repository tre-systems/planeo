import { afterEach, describe, expect, it } from "vitest";

import {
  getAIAgents,
  isAIAgentId,
  resetAIAgents,
  senderDisplayName,
  setAIAgents,
} from "./aiAgent";
import { DEFAULT_AGENTS } from "./config";

describe("aiAgent roster synchronization", () => {
  afterEach(() => {
    resetAIAgents();
  });

  it("returns defaults until overridden and ignores empty arrays", () => {
    expect(getAIAgents()).toEqual(DEFAULT_AGENTS);
    setAIAgents([]);
    expect(getAIAgents()).toEqual(DEFAULT_AGENTS);
  });

  it("updates roster, identity lookup, and sender display names together", () => {
    setAIAgents([{ id: "custom-1", displayName: "Lyra" }]);
    expect(isAIAgentId("custom-1")).toBe(true);
    expect(isAIAgentId("ai-agent-1")).toBe(false);
    expect(senderDisplayName({ userId: "custom-1" })).toBe("Lyra");
    expect(senderDisplayName({ userId: "custom-1", name: "Override" })).toBe(
      "Override",
    );
  });
});
