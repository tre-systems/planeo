// Typed client for the Worker's AI, TTS, and auth-status routes. Attaches
// runtime session credentials (owner bearer token and/or visitor BYOK Gemini
// key) from aiControlStore so no paid secret ever needs to be baked into the
// client bundle.
import type { ActionResult } from "@/domain/actionResult";
import type { AgentSelfState, ParsedAIResponse } from "@/domain/aiAction";
import type { Message } from "@/domain/message";
import {
  getEffectiveBearerToken,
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

const buildAuthHeaders = (options: {
  includeByok: boolean;
  writeTokenOverride?: string | undefined;
}): Record<string, string> => {
  const state = useAiControlStore.getState();
  const token = options.writeTokenOverride ?? getEffectiveBearerToken(state);
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (options.includeByok && state.byokApiKey) {
    headers["X-Gemini-Api-Key"] = state.byokApiKey;
  }
  return headers;
};

const postAction = async <T>(
  path: string,
  body: unknown,
  options: { includeByok: boolean; writeTokenOverride?: string | undefined },
): Promise<ActionResult<T>> => {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...buildAuthHeaders(options),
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
      headers: buildAuthHeaders({ includeByok: true }),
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

export const verifyOwnerPasscode = async (
  token: string,
): Promise<{ ok: boolean }> => {
  try {
    const response = await fetch("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    return { ok: response.ok };
  } catch {
    return { ok: false };
  }
};

export const gatherWorld = async (): Promise<
  { ok: true; boxes: number; agents: number } | { ok: false }
> => {
  try {
    const response = await fetch("/api/world/gather", {
      method: "POST",
      headers: buildAuthHeaders({ includeByok: false }),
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
    { includeByok: true, writeTokenOverride: writeToken },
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
    { includeByok: true, writeTokenOverride: writeToken },
  );

export const fetchAgentSpeechBlob = async (
  messageId: string,
): Promise<ActionResult<{ blob: Blob; voice: string }>> => {
  try {
    const response = await fetch(`/api/tts/${encodeURIComponent(messageId)}`, {
      method: "GET",
      headers: buildAuthHeaders({ includeByok: true }),
    });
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
