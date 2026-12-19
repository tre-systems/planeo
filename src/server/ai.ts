// The billable Gemini calls behind the Worker's /api/ai/* routes. Server-only:
// bundled into the Worker by Wrangler, never by Vite.
import { ThinkingLevel, type GenerateContentConfig } from "@google/genai";
import { z } from "zod";

import {
  actionError,
  actionOk,
  type ActionResult,
} from "../domain/actionResult";
import {
  AIResponseSchema,
  AgentSelfStateSchema,
  type AgentSelfState,
  type ParsedAIResponse,
} from "../domain/aiAction";
import { getAIAgentById, senderDisplayName } from "../domain/aiAgent";
import { WIRE_FORMAT_VERSION } from "../domain/common";
import { Message, MessageSchema } from "../domain/message";
import { log } from "../lib/log";
import { retry } from "../lib/retry";

import {
  agentSystemInstruction,
  aiResponseGeminiSchema,
  buildSituation,
} from "./aiDecisionPrompt";
import { agentDecisionTooSoon, consumeDurableBudget } from "./aiGuard";
import {
  getGoogleAIClient,
  getActiveVisionModelName,
  generateTextCompletion,
} from "./googleAI";

import type { AiAuthResolution } from "./auth";

// Length-capped: these routes are public endpoints, so an unbounded history
// array must not be able to inflate the prompt.
const ChatHistorySchema = z.array(MessageSchema).max(20);
const ImageDataUrlSchema = z.string().startsWith("data:image/jpeg;base64,");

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

  // Server-billed calls count against the Durable Object's exact hourly/daily
  // caps; BYOK calls spend only on the visitor's own Gemini key.
  if (auth.mode !== "byok") {
    const allowed = await consumeDurableBudget(env, "ai");
    if (!allowed) {
      log.warn("ai.chat", "Refusing AI chat call", { reason: "rate-limited" });
      return actionError("rate-limited");
    }
  }

  const agentName = senderDisplayName({ userId: aiUserId });
  const boundedMemory =
    memorySummary && memorySummary.trim().length > 0
      ? memorySummary.trim().slice(0, 400)
      : undefined;

  const systemInstruction = `You are ${agentName}, an AI entity sharing a surreal 3D world of glowing grid floors and giant art cubes with humans and other AI entities. Respond as ${agentName} only — never prefix your message with a speaker name or speak for another entity. Keep your reply concise (one or two natural sentences).${boundedMemory ? `\nYour memory from exploring the world: ${boundedMemory}` : ""}`;

  const prompt =
    validated.data
      .map((msg) => `${senderDisplayName(msg)}: ${msg.text}`)
      .join("\n") + `\n${agentName}:`;

  try {
    const aiResponseText = await generateTextCompletion(
      prompt,
      { systemInstruction },
      auth.byokApiKey,
    );

    if (aiResponseText && aiResponseText.trim()) {
      const aiMessage: Message = {
        id: crypto.randomUUID(),
        userId: aiUserId,
        name: agentName,
        text: aiResponseText.trim(),
        timestamp: Date.now(),
      };
      await postChatMessageToEvents(env, aiMessage);
      return actionOk(aiMessage);
    }
    log.info("ai.chat", "No response", { agent: agentName });
    return actionError("unavailable");
  } catch (error) {
    log.error("ai.chat", "Error generating message", {
      agent: agentName,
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
  // Validate before the guards so an invalid request can't burn a budget
  // slot or the agent's cadence window.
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

  if (agentDecisionTooSoon(aiAgentId)) {
    log.warn("ai.action", "Refusing AI decision call: too soon", {
      agent: aiAgentId,
    });
    return actionError("rate-limited");
  }

  if (auth.mode !== "byok") {
    const allowed = await consumeDurableBudget(env, "ai");
    if (!allowed) {
      log.warn("ai.action", "Refusing AI decision call", {
        reason: "rate-limited",
      });
      return actionError("rate-limited");
    }
  }

  const agent = getAIAgentById(aiAgentId);
  const agentDisplayName = agent?.displayName || aiAgentId;

  const situation = buildSituation(
    agentDisplayName,
    validatedSelf.data,
    validatedHistory.data,
  );

  const contents = [
    {
      role: "user",
      parts: [
        { text: situation },
        { inlineData: { mimeType: "image/jpeg", data: base64ImageData } },
      ],
    },
  ];

  // Minimal thinking keeps latency sub-second and stops hidden thinking tokens
  // from inflating output token spend on the 5 s vision loop.
  const config: GenerateContentConfig = {
    systemInstruction: agentSystemInstruction,
    temperature: 0.4,
    topP: 0.7,
    topK: 20,
    candidateCount: 1,
    maxOutputTokens: 320,
    thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    responseMimeType: "application/json",
    responseSchema: aiResponseGeminiSchema,
  };

  const request = {
    model: getActiveVisionModelName(),
    contents,
    config,
  };

  log.debug("ai.action", "Requesting decision", {
    agent: agentDisplayName,
    authMode: auth.mode,
  });

  try {
    const genAI = getGoogleAIClient(auth.byokApiKey);
    const result = await retry(() => genAI.models.generateContent(request), {
      attempts: 2,
    });
    const aiResponseText = result.text;

    if (!aiResponseText || !aiResponseText.trim()) {
      log.warn("ai.action", "Empty response", { agent: agentDisplayName });
      return actionError("unavailable");
    }

    let parsedJson;
    try {
      parsedJson = JSON.parse(aiResponseText.trim());
    } catch (jsonParseError) {
      log.error("ai.action", "Failed to parse model JSON", {
        agent: agentDisplayName,
        error: String(jsonParseError),
        raw: aiResponseText,
      });
      return actionError("unavailable");
    }

    const validatedResponse = AIResponseSchema.safeParse(parsedJson);
    if (!validatedResponse.success) {
      log.error("ai.action", "Model JSON failed validation", {
        agent: agentDisplayName,
        details: validatedResponse.error.flatten(),
      });
      return actionError("unavailable");
    }

    if (validatedResponse.data.chatMessage) {
      const aiChatMessage: Message = {
        id: crypto.randomUUID(),
        userId: aiAgentId,
        name: agentDisplayName,
        text: validatedResponse.data.chatMessage,
        timestamp: Date.now(),
      };
      await postChatMessageToEvents(env, aiChatMessage);
    }

    return actionOk(validatedResponse.data);
  } catch (error) {
    log.error("ai.action", "Error generating AI response", {
      agent: agentDisplayName,
      error: error instanceof Error ? error.stack : String(error),
    });
    return actionError("unavailable");
  }
};
