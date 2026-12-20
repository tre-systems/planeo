import { describe, expect, it } from "vitest";

import { pickRespondingAgentIds } from "./aiChatRouting";

const agents = [
  { id: "a1", displayName: "Orion" },
  { id: "a2", displayName: "Nova" },
  { id: "a3", displayName: "Vega" },
];

describe("pickRespondingAgentIds", () => {
  it("returns empty for no agents and the sole agent for a roster of one", () => {
    expect(pickRespondingAgentIds("hello", [], null)).toEqual([]);
    expect(pickRespondingAgentIds("hello", [agents[0]], null)).toEqual(["a1"]);
  });

  it("routes directly to mentioned agents in mention order (capped at 2)", () => {
    expect(
      pickRespondingAgentIds("Hey Nova, what is that cube?", agents, "a2"),
    ).toEqual(["a2"]);
    expect(
      pickRespondingAgentIds("Vega and Orion, can you see me?", agents, null),
    ).toEqual(["a3", "a1"]);
    expect(
      pickRespondingAgentIds("Nova, Vega, and Orion hello", agents, null),
    ).toEqual(["a2", "a3"]);
  });

  it("routes group prompts to up to two agents starting after the last responder", () => {
    expect(
      pickRespondingAgentIds("What do you both see?", agents, null),
    ).toEqual(["a1", "a2"]);
    expect(pickRespondingAgentIds("Hey everyone!", agents, "a1")).toEqual([
      "a2",
      "a3",
    ]);
    expect(
      pickRespondingAgentIds(
        "What do you three think of that painting?",
        agents,
        "a2",
      ),
    ).toEqual(["a3", "a1"]);
  });

  it("rotates round-robin for general messages", () => {
    expect(pickRespondingAgentIds("hi there", agents, null)).toEqual(["a1"]);
    expect(pickRespondingAgentIds("hi there", agents, "a1")).toEqual(["a2"]);
    expect(pickRespondingAgentIds("hi there", agents, "a2")).toEqual(["a3"]);
    expect(pickRespondingAgentIds("hi there", agents, "a3")).toEqual(["a1"]);
  });
});
