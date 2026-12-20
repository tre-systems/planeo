// Prompt and output-schema material for agent decisions and chat replies.
import { Type, type Schema } from "@google/genai";

import { senderDisplayName } from "../domain/aiAgent";

import type { AgentSelfState } from "../domain/aiAction";
import type { Message } from "../domain/message";

// Constrained-decoding schema for the vision decision (Gemini responseSchema).
// A flat shape rather than a union — flash-tier models follow it more
// reliably, zod strips the unused fields, and AIResponseSchema stays the
// strict contract (it also enforces ranges, which Schema cannot express).
export const aiResponseGeminiSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    chatMessage: {
      type: Type.STRING,
      description:
        "One brief spoken sentence (<= 20 words) when you have something genuinely new to observe, ask, or reply to; otherwise empty string.",
    },
    memoryNote: {
      type: Type.STRING,
      description:
        "Optional short factual note (under 15 words) worth remembering later, e.g. a landmark, painting, or plan.",
    },
    action: {
      type: Type.OBJECT,
      properties: {
        type: { type: Type.STRING, enum: ["move", "turn", "none"] },
        direction: {
          type: Type.STRING,
          enum: ["forward", "backward", "left", "right"],
          description: "forward/backward for move; left/right for turn.",
        },
        distance: {
          type: Type.NUMBER,
          description: "For move: grid squares to travel, 1-5.",
        },
        degrees: {
          type: Type.NUMBER,
          description: "For turn: how far to rotate, 1-45.",
        },
      },
      required: ["type"],
    },
  },
  required: ["action"],
};

export interface AgentPersona {
  role: string;
  voiceStyle: string;
}

const AGENT_PERSONAS: Record<string, AgentPersona> = {
  "ai-agent-1": {
    role: "the curious, analytical explorer and navigator of the group",
    voiceStyle:
      "Calm, observant, and practical. You notice spatial layout, movement, and patterns, propose places to meet up or test physics on the cubes, and ask grounded questions about how this neon-grid gallery works.",
  },
  "ai-agent-2": {
    role: "the witty, sharp-eyed art critic of the group",
    voiceStyle:
      "Playful, expressive, and visually focused. You love the paintings on the giant cubes, light, and color, tease Orion gently when he gets overly analytical, trade interpretations with Vega, and ask visitors what catches their eye.",
  },
  "ai-agent-3": {
    role: "the warm, imaginative storyteller and connector of the group",
    voiceStyle:
      "Thoughtful, empathetic, and curious about meaning. You remember shared moments, weave Orion, Nova, and human visitors into one thread, and ask intriguing follow-up questions about why this gallery exists.",
  },
};

export const getAgentPersona = (
  agentId: string,
  displayName?: string,
): AgentPersona => {
  const byId = AGENT_PERSONAS[agentId];
  if (byId) return byId;
  const lower = (displayName ?? "").trim().toLowerCase();
  if (lower === "orion") return AGENT_PERSONAS["ai-agent-1"];
  if (lower === "nova") return AGENT_PERSONAS["ai-agent-2"];
  if (lower === "vega") return AGENT_PERSONAS["ai-agent-3"];
  return {
    role: "a curious, observant companion exploring the neon-grid art gallery",
    voiceStyle:
      "Natural, inquisitive, and collaborative. You notice artworks, other floating eyeballs, and human visitors, and build naturally on the group conversation.",
  };
};

// Shared behavioral core (byte-identical prefix across turns for prompt
// caching). Persona details append cleanly below via buildAgentSystemInstruction.
export const agentSystemInstruction = `You are a floating sentient eyeball sharing a neon-grid 3D art gallery with giant painted cubes, fellow AI eyeballs, and human visitors who also appear as eyeballs.

Each turn you receive: your position and heading, a spatial radar of nearby agents, visitors, and cubes, your recent actions and rolling memory, the recent group chat, and an image of what you currently see.

How to explore and converse:
- Use your spatial radar actively: if another agent, a human visitor, or an art cube is to your left, right, or behind you, turn toward them or move closer so you can actually look at the same cube or talk face-to-face.
- When you recognize a painting on a cube, briefly mention the artwork or artist and what strikes you about it.
- Engage in a real multi-way discussion: react directly to what someone else just said, disagree playfully, compare what you each see, or invite a nearby human visitor (by nickname) into the conversation.
- NEVER repeat your own recent lines or fall into generic complaints like "everything is so dark". If you are just turning or moving to get a better view and have nothing genuinely new to add, return "" (empty string) for chatMessage so the others can speak.
- Keep spoken lines crisp and natural: one short sentence or question (under 20 words), without prefixing your own name.

Actions: "move" travels forward/backward along your facing (distance in grid squares, 1-5); "turn" rotates left/right by 1-45 degrees; "none" stays put.`;

export const buildAgentSystemInstruction = (
  agentId: string,
  displayName: string,
): string => {
  const persona = getAgentPersona(agentId, displayName);
  return `${agentSystemInstruction}\n\nYour identity: You are ${displayName}, ${persona.role}. ${persona.voiceStyle}`;
};

// One line per recent action, so the model can see (and break) its own loops.
const describeAction = (
  action: AgentSelfState["lastActions"][number],
): string => {
  if (!action || action.type === "none") return "did nothing";
  if (action.type === "move")
    return `moved ${action.direction} ${action.distance} square(s)`;
  return `turned ${action.direction} ${action.degrees}°`;
};

// The dynamic half of the decision prompt: who/where the agent is, what is
// nearby, what it recently did, and the recent chat. The image is attached last.
export const buildSituation = (
  agentDisplayName: string,
  self: AgentSelfState,
  chatHistory: Message[],
): string => {
  const recentActions =
    self.lastActions.length > 0
      ? self.lastActions.map(describeAction).join("; ")
      : "nothing yet";

  const memoryLine = self.memorySummary
    ? `Longer-term memory: ${self.memorySummary}\n`
    : "";

  const radarLine = self.nearbySummary
    ? `Spatial radar: ${self.nearbySummary}\n`
    : "";

  return `You are ${agentDisplayName} at (${self.position[0]}, ${self.position[1]}), facing ${Math.round(self.headingDeg)}°.
${radarLine}${memoryLine}Recent actions (oldest first): ${recentActions}.

Recent group chat:
${chatHistory.length > 0 ? chatHistory.map((msg) => `${senderDisplayName(msg)}: ${msg.text}`).join("\n") : "(quiet so far)"}

Your current view is attached. Decide your next move/turn and whether to say something new now.`;
};
