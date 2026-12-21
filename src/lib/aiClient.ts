// Typed client for the Worker's AI, TTS, and status routes.
import type { ActionResult } from "@/domain/actionResult";
import type { AgentSelfState, ParsedAIResponse } from "@/domain/aiAction";
import type { Message } from "@/domain/message";
import { worldWriteToken } from "@/lib/worldAuth";
import {
  useAiControlStore,
  type ActiveAiProvider,
  type AiBudgetTelemetry,
  type ClientAiAuthMode,
} from "@/stores/aiControlStore";

export interface AiStatusResponse {
  authMode: ClientAiAuthMode;
  requiresAuth: boolean;
  publicFreeTier: boolean;
  serverAiConfigured: boolean;
  serverTtsConfigured: boolean;
  activeProvider: ActiveAiProvider;
  activeModel: string;
  ttsModel?: string;
  budget: AiBudgetTelemetry;
}

const buildAuthHeaders = (
  writeTokenOverride?: string,
): Record<string, string> => {
  const token = writeTokenOverride ?? worldWriteToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

const postAction = async <T>(
  path: string,
  body: unknown,
  writeTokenOverride?: string,
): Promise<ActionResult<T>> => {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...buildAuthHeaders(writeTokenOverride),
      },
      body: JSON.stringify(body),
    });
    return (await response.json()) as ActionResult<T>;
  } catch {
    return { ok: false, reason: "unavailable" };
  }
};

export const fetchAiStatus = async (): Promise<AiStatusResponse | null> => {
  try {
    const response = await fetch("/api/ai/status", {
      method: "GET",
      headers: buildAuthHeaders(),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const status = (await response.json()) as AiStatusResponse;
    useAiControlStore.getState().applyStatus(status);
    return status;
  } catch {
    return null;
  }
};

export const gatherWorld = async (): Promise<
  { ok: true; boxes: number; agents: number } | { ok: false }
> => {
  try {
    const response = await fetch("/api/world/gather", {
      method: "POST",
      headers: buildAuthHeaders(),
    });
    if (!response.ok) return { ok: false };
    return (await response.json()) as {
      ok: true;
      boxes: number;
      agents: number;
    };
  } catch {
    return { ok: false };
  }
};

export const generateAiActionAndChat = (
  agentId: string,
  imageDataUrl: string,
  chatHistory: Message[],
  selfState: AgentSelfState,
  writeToken?: string,
): Promise<ActionResult<ParsedAIResponse>> =>
  postAction(
    "/api/ai/decision",
    { agentId, imageDataUrl, chatHistory, selfState },
    writeToken,
  );

export const generateAiChatMessage = (
  chatHistory: Message[],
  agentId: string,
  writeToken?: string,
  memorySummary?: string,
): Promise<ActionResult<Message>> =>
  postAction(
    "/api/ai/chat",
    memorySummary
      ? { agentId, chatHistory, memorySummary }
      : { agentId, chatHistory },
    writeToken,
  );

export const fetchAgentSpeechBlob = async (
  messageId: string,
  options?: { cachedOnly?: boolean },
): Promise<ActionResult<{ blob: Blob; voice: string }>> => {
  try {
    const query = options?.cachedOnly ? "?cachedOnly=1" : "";
    const response = await fetch(
      `/api/tts/${encodeURIComponent(messageId)}${query}`,
      {
        method: "GET",
        headers: buildAuthHeaders(),
      },
    );
    if (!response.ok) {
      if (response.status === 401) return { ok: false, reason: "unauthorized" };
      if (response.status === 429) return { ok: false, reason: "rate-limited" };
      if (response.status === 400)
        return { ok: false, reason: "invalid-input" };
      return { ok: false, reason: "unavailable" };
    }
    const blob = await response.blob();
    if (!blob.size) return { ok: false, reason: "unavailable" };
    return {
      ok: true,
      value: {
        blob,
        voice: response.headers.get("X-Planeo-Voice") ?? "",
      },
    };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
};
