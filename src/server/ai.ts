// AI inference behind the Worker's /api/ai/* routes. Server-only: bundled into
// the Worker by Wrangler, never by Vite (relative imports only).
//
// Cost-safety invariants:
// - Runs exclusively on Cloudflare Workers AI (@cf/google/gemma-4-26b-a4b-it).
// - Every call reserves pessimistic Neurons + checks hourly/UTC-daily call
//   limits, UTC-daily Neuron ceiling, and global per-agent cooldown in the
//   single EventHub DO SQLite ledger BEFORE calling the model, then reconciles
//   actual `usage.neurons`.
import { z } from "zod";

import {
  actionError,
  actionOk,
  type ActionResult,
} from "../domain/actionResult";
import {
  AgentSelfStateSchema,
  type AgentSelfState,
  type ParsedAIResponse,
} from "../domain/aiAction";
import { getAIAgentById, senderDisplayName } from "../domain/aiAgent";
import { WIRE_FORMAT_VERSION } from "../domain/common";
import { Message, MessageSchema } from "../domain/message";
import { log } from "../lib/log";

import {
  buildAgentSystemInstruction,
  buildSituation,
  getAgentPersona,
} from "./aiDecisionPrompt";
import {
  agentDecisionTooSoon,
  consumeDurableBudget,
  reconcileDurableNeurons,
} from "./aiGuard";
import { isNearDuplicateLine } from "./tts";
import {
  ESTIMATED_CHAT_NEURONS,
  ESTIMATED_VISION_NEURONS,
  isWorkersAiAvailable,
  parseAndNormalizeDecisionJson,
  runWorkersAiChat,
  runWorkersAiDecision,
} from "./workersAI";

import type { AiAuthResolution } from "./auth";

// Hard input caps at the Worker boundary so oversized payloads cannot inflate
// vision or text token spend on public routes. A genuine 320x200 JPEG is ~6-25 KB.
export const MAX_IMAGE_DATA_URL_BYTES = 65_536;
const MAX_CHAT_HISTORY_IN_PROMPT = 12;
const MAX_CHAT_MSG_PROMPT_CHARS = 240;

const GLOBAL_DECISION_COOLDOWN_MS = 7_500;
const GLOBAL_CHAT_COOLDOWN_MS = 3_000;

const ChatHistorySchema = z.array(MessageSchema).max(20);
const ImageDataUrlSchema = z
  .string()
  .max(MAX_IMAGE_DATA_URL_BYTES)
  .startsWith("data:image/jpeg;base64,");

export type ResolvedAiProvider = "workers-ai";

export const resolveAiProvider = (
  env: Partial<Env> & Record<string, unknown>,
  auth: AiAuthResolution,
): ResolvedAiProvider | null => {
  if (auth.mode === "denied") return null;
  return isWorkersAiAvailable(env) ? "workers-ai" : null;
};

const stripSpeakerPrefix = (text: string, agentName: string): string => {
  const escaped = agentName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`^${escaped}\\s*:\\s*`, "i"), "").trim();
};

const clampHistoryForPrompt = (messages: Message[]): Message[] =>
  messages.slice(-MAX_CHAT_HISTORY_IN_PROMPT).map((msg) => ({
    ...msg,
    text: msg.text.slice(0, MAX_CHAT_MSG_PROMPT_CHARS),
  }));

// Broadcast a chat message through the EventHub Durable Object (the single
// real-time authority). Best-effort: failures are logged, not thrown, so a
// broken hub doesn't break the AI loop.
const postChatMessageToEvents = async (
  env: Env,
  message: Message,
): Promise<void> => {
  try {
    const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
    // Server-side writer: present the write token when the world requires one.
    const token = process.env["WORLD_WRITE_TOKEN"];
    await stub.fetch("https://event-hub/api/events", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        v: WIRE_FORMAT_VERSION,
        ...message,
        type: "chatMessage" as const,
      }),
    });
  } catch (error) {
    log.error("ai.broadcast", "Failed to broadcast via EVENT_HUB", {
      error: String(error),
    });
  }
};

export const generateAiChatMessage = async (
  env: Env,
  chatHistory: Message[],
  aiUserId: string,
  auth: AiAuthResolution,
  memorySummary?: string,
): Promise<ActionResult<Message>> => {
  // Validate before budget accounting so an invalid request can't burn a slot.
  const validated = ChatHistorySchema.safeParse(chatHistory);
  if (!validated.success || !aiUserId) {
    log.warn("ai.chat", "Invalid input to generateAiChatMessage");
    return actionError("invalid-input");
  }

  if (auth.mode === "denied") {
    log.warn("ai.chat", "Refusing AI chat call", { reason: "unauthorized" });
    return actionError("unauthorized");
  }

  const provider = resolveAiProvider(
    env as Partial<Env> & Record<string, unknown>,
    auth,
  );
  if (!provider) {
    log.warn("ai.chat", "No AI provider available for auth mode", {
      authMode: auth.mode,
    });
    return actionError("unavailable");
  }

  const budget = await consumeDurableBudget(env, "ai", {
    estimatedNeurons: ESTIMATED_CHAT_NEURONS,
    cooldownKey: `chat:${aiUserId}`,
    cooldownMs: GLOBAL_CHAT_COOLDOWN_MS,
  });
  if (!budget.allowed) {
    log.warn("ai.chat", "Refusing AI chat call", { reason: "rate-limited" });
    return actionError("rate-limited");
  }
  const budgetEntryId = budget.entryId;

  const agentName = senderDisplayName({ userId: aiUserId });
  const persona = getAgentPersona(aiUserId, agentName);
  const boundedMemory =
    memorySummary && memorySummary.trim().length > 0
      ? memorySummary.trim().slice(0, 400)
      : undefined;

  const systemInstruction = `You are ${agentName}, ${persona.role}, sharing a neon-grid 3D art gallery of giant painted cubes and architectural landmarks with fellow AI eyeballs and human visitors. ${persona.voiceStyle} Respond as ${agentName} only — never prefix your message with a speaker name or speak for another entity. Keep your reply punchy and natural (one short sentence, ideally under 16 words).${boundedMemory ? `\nYour memory from exploring the world: ${boundedMemory}` : ""}`;

  const prompt =
    clampHistoryForPrompt(validated.data)
      .map((msg) => `${senderDisplayName(msg)}: ${msg.text}`)
      .join("\n") + `\n${agentName}:`;

  try {
    const result = await runWorkersAiChat(env, systemInstruction, prompt);
    await reconcileDurableNeurons(env, budgetEntryId, result.neurons);
    const aiResponseText = result.text;

    if (aiResponseText && aiResponseText.trim()) {
      const cleanedText = stripSpeakerPrefix(aiResponseText, agentName).slice(
        0,
        400,
      );
      if (!cleanedText) return actionError("unavailable");
      const aiMessage: Message = {
        id: crypto.randomUUID(),
        userId: aiUserId,
        name: agentName,
        text: cleanedText,
        timestamp: Date.now(),
      };
      await postChatMessageToEvents(env, aiMessage);
      return actionOk(aiMessage);
    }
    log.info("ai.chat", "No response", { agent: agentName, provider });
    return actionError("unavailable");
  } catch (error) {
    log.error("ai.chat", "Error generating message", {
      agent: agentName,
      provider,
      error: error instanceof Error ? error.stack : String(error),
    });
    return actionError("unavailable");
  }
};

export const generateAiActionAndChat = async (
  env: Env,
  aiAgentId: string,
  imageDataUrl: string,
  chatHistory: Message[],
  selfState: AgentSelfState,
  auth: AiAuthResolution,
): Promise<ActionResult<ParsedAIResponse>> => {
  // Validate before the guards so an invalid or oversized request can't burn a
  // budget slot or the agent's cadence window.
  const validatedHistory = ChatHistorySchema.safeParse(chatHistory);
  const validatedSelf = AgentSelfStateSchema.safeParse(selfState);
  const base64ImageData = imageDataUrl.split(",")[1];
  if (
    !aiAgentId ||
    !ImageDataUrlSchema.safeParse(imageDataUrl).success ||
    !base64ImageData ||
    !validatedHistory.success ||
    !validatedSelf.success
  ) {
    log.warn("ai.action", "Invalid input to generateAiActionAndChat");
    return actionError("invalid-input");
  }

  if (auth.mode === "denied") {
    log.warn("ai.action", "Refusing AI decision call", {
      reason: "unauthorized",
    });
    return actionError("unauthorized");
  }

  const provider = resolveAiProvider(
    env as Partial<Env> & Record<string, unknown>,
    auth,
  );
  if (!provider) {
    log.warn("ai.action", "No AI provider available for auth mode", {
      authMode: auth.mode,
    });
    return actionError("unavailable");
  }

  if (agentDecisionTooSoon(aiAgentId)) {
    log.warn("ai.action", "Refusing AI decision call: too soon", {
      agent: aiAgentId,
    });
    return actionError("rate-limited");
  }

  const budget = await consumeDurableBudget(env, "ai", {
    estimatedNeurons: ESTIMATED_VISION_NEURONS,
    cooldownKey: `decision:${aiAgentId}`,
    cooldownMs: GLOBAL_DECISION_COOLDOWN_MS,
  });
  if (!budget.allowed) {
    log.warn("ai.action", "Refusing AI decision call", {
      reason: "rate-limited",
    });
    return actionError("rate-limited");
  }
  const budgetEntryId = budget.entryId;

  const agent = getAIAgentById(aiAgentId);
  const agentDisplayName = agent?.displayName || aiAgentId;
  const systemInstruction = buildAgentSystemInstruction(
    aiAgentId,
    agentDisplayName,
  );

  const situation = buildSituation(
    agentDisplayName,
    validatedSelf.data,
    clampHistoryForPrompt(validatedHistory.data),
  );

  log.debug("ai.action", "Requesting decision", {
    agent: agentDisplayName,
    authMode: auth.mode,
    provider,
  });

  try {
    const result = await runWorkersAiDecision(
      env,
      systemInstruction,
      situation,
      imageDataUrl,
    );
    await reconcileDurableNeurons(env, budgetEntryId, result.neurons);
    const aiResponseText = result.text;

    if (!aiResponseText || !aiResponseText.trim()) {
      log.warn("ai.action", "Empty response", {
        agent: agentDisplayName,
        provider,
      });
      return actionError("unavailable");
    }

    const validatedResponse = parseAndNormalizeDecisionJson(aiResponseText);
    if (!validatedResponse) {
      log.error("ai.action", "Model JSON failed parsing or validation", {
        agent: agentDisplayName,
        provider,
        raw: aiResponseText.slice(0, 300),
      });
      return actionError("unavailable");
    }

    if (validatedResponse.chatMessage) {
      const cleanedChat = stripSpeakerPrefix(
        validatedResponse.chatMessage,
        agentDisplayName,
      );
      const recentSameAgentLines = validatedHistory.data
        .filter((m) => m.userId === aiAgentId)
        .slice(-3)
        .map((m) => m.text);
      const recentAnyLines = validatedHistory.data.slice(-4).map((m) => m.text);
      if (
        cleanedChat &&
        !isNearDuplicateLine(cleanedChat, [
          ...recentSameAgentLines,
          ...recentAnyLines,
        ])
      ) {
        const aiChatMessage: Message = {
          id: crypto.randomUUID(),
          userId: aiAgentId,
          name: agentDisplayName,
          text: cleanedChat,
          timestamp: Date.now(),
        };
        await postChatMessageToEvents(env, aiChatMessage);
      } else {
        log.debug("ai.action", "Suppressed near-duplicate autonomous line", {
          agent: agentDisplayName,
        });
      }
    }

    return actionOk(validatedResponse);
  } catch (error) {
    log.error("ai.action", "Error generating AI response", {
      agent: agentDisplayName,
      provider,
      error: error instanceof Error ? error.stack : String(error),
    });
    return actionError("unavailable");
  }
};
