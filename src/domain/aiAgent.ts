import { type AIAgent, parseAgentsConfig } from "./config";

// AI agents come from the DO's authoritative world config once connected,
// falling back to VITE_AI_AGENTS_CONFIG in client builds, AI_AGENTS_CONFIG on
// the server/Node, or the Orion/Nova defaults. Memoized so env parsing runs
// once per context; no env reads occur at module load time.
let parsedAIAgents: AIAgent[] | null = null;

const readRawAgentsConfig = (): string | undefined => {
  const viteConfig =
    typeof import.meta !== "undefined" && import.meta.env
      ? (import.meta.env["VITE_AI_AGENTS_CONFIG"] as string | undefined)
      : undefined;
  if (viteConfig) return viteConfig;
  return typeof process === "undefined"
    ? undefined
    : process.env["AI_AGENTS_CONFIG"];
};

export const getAIAgents = (): AIAgent[] => {
  if (parsedAIAgents !== null) return parsedAIAgents;
  parsedAIAgents = parseAgentsConfig(readRawAgentsConfig());
  return parsedAIAgents;
};

// Synchronize the in-process roster with the EventHub DO's authoritative list.
export const setAIAgents = (agents: AIAgent[]): void => {
  if (agents.length > 0) {
    parsedAIAgents = agents;
  }
};

export const resetAIAgents = (): void => {
  parsedAIAgents = null;
};

export const isAIAgentId = (userId: string): boolean =>
  getAIAgents().some((agent) => agent.id === userId);

export const getAIAgentById = (userId: string): AIAgent | undefined =>
  getAIAgents().find((agent) => agent.id === userId);

// The one display-name fallback chain for a message sender: explicit name,
// else the agent's configured displayName, else the raw user id. Every
// prompt-builder and UI label uses this so the chains can't drift apart.
export const senderDisplayName = (msg: {
  userId: string;
  name?: string | undefined;
}): string =>
  msg.name ||
  (isAIAgentId(msg.userId)
    ? getAIAgentById(msg.userId)?.displayName || msg.userId
    : msg.userId);
