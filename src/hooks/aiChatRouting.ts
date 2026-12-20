// Pure routing logic for multi-agent text chat replies. Keeps responses
// conversational across all configured agents without flooding Gemini:
// - Explicit name mentions pick those agents in mention order (max 2).
// - Group prompts ("both", "everyone", "you two", etc.) pick up to 2 agents.
// - Otherwise, rotate round-robin away from the last agent who responded.
import type { AIAgent } from "@/domain/config";

const MAX_RESPONDERS_PER_MESSAGE = 2;

const GROUP_ADDRESS_PATTERN =
  /\b(both|everyone|everybody|you two|you three|you all|all of you|all three|agents|guys|folks|y'all)\b/i;

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const pickRespondingAgentIds = (
  text: string,
  agents: AIAgent[],
  lastResponderId: string | null,
): string[] => {
  if (agents.length === 0) return [];
  if (agents.length === 1) return [agents[0].id];

  // 1. Direct name mentions, ordered by first appearance in the message.
  const mentioned: Array<{ id: string; index: number }> = [];
  for (const agent of agents) {
    const label = agent.displayName || agent.id;
    const match = new RegExp(`\\b${escapeRegExp(label)}\\b`, "i").exec(text);
    if (match) {
      mentioned.push({ id: agent.id, index: match.index });
    }
  }
  if (mentioned.length > 0) {
    mentioned.sort((a, b) => a.index - b.index);
    return mentioned
      .slice(0, MAX_RESPONDERS_PER_MESSAGE)
      .map((entry) => entry.id);
  }

  // Compute rotation start index so turns alternate naturally.
  const lastIndex = lastResponderId
    ? agents.findIndex((agent) => agent.id === lastResponderId)
    : -1;
  const startIndex = (lastIndex + 1) % agents.length;

  // 2. Group prompts elicit staggered replies from up to two agents.
  if (GROUP_ADDRESS_PATTERN.test(text)) {
    const count = Math.min(agents.length, MAX_RESPONDERS_PER_MESSAGE);
    const chosen: string[] = [];
    for (let i = 0; i < count; i++) {
      chosen.push(agents[(startIndex + i) % agents.length].id);
    }
    return chosen;
  }

  // 3. Default: single reply rotating across agents.
  return [agents[startIndex].id];
};
