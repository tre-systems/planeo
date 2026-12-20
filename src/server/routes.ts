// HTTP handlers for the Worker's billable API and auth-status routes. Every
// route parses its body at the boundary, resolves authorization via auth.ts
// (fail-closed by default), and returns ActionResult JSON.
import { z } from "zod";

import { AgentSelfStateSchema } from "../domain/aiAction";
import { MessageSchema } from "../domain/message";

import {
  MAX_IMAGE_DATA_URL_BYTES,
  generateAiActionAndChat,
  generateAiChatMessage,
  resolveAiProvider,
} from "./ai";
import { getDurableBudgetStatus, readBudgetLimits } from "./aiGuard";
import { authorizeAiRequest, matchesOwnerToken } from "./auth";
import { getActiveVisionModelName } from "./googleAI";
import { getActiveWorkersTtsModelName, isWorkersTtsAvailable } from "./tts";
import { getActiveWorkersAiModelName } from "./workersAI";

import type { ActionResult } from "../domain/actionResult";

const INVALID: ActionResult<never> = { ok: false, reason: "invalid-input" };

const readJson = async (request: Request): Promise<unknown | undefined> => {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
};

const DecisionBodySchema = z.object({
  agentId: z.string().min(1),
  imageDataUrl: z.string().max(MAX_IMAGE_DATA_URL_BYTES),
  chatHistory: z.array(MessageSchema).max(20),
  selfState: AgentSelfStateSchema,
});

const ChatBodySchema = z.object({
  agentId: z.string().min(1),
  chatHistory: z.array(MessageSchema).max(20),
  memorySummary: z.string().max(400).optional(),
});

const AuthVerifyBodySchema = z.object({
  token: z.string().min(1).max(256),
});

const TTS_MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TTS_CACHE_TTL_SECONDS = 86_400;

const getEdgeCache = (): Cache | undefined =>
  typeof caches !== "undefined"
    ? (caches as unknown as { default?: Cache }).default
    : undefined;

export const handleAiStatus = async (
  request: Request,
  env: Env,
): Promise<Response> => {
  const auth = await authorizeAiRequest(request.headers, env, {
    allowByok: true,
    allowPublicFreeTier: true,
  });
  const limits = readBudgetLimits(env);
  const usage = await getDurableBudgetStatus(env);
  const envRecord = env as Partial<Env> & Record<string, unknown>;
  const provider = resolveAiProvider(envRecord, auth);
  const serverAiConfigured = provider !== null && auth.mode !== "byok";
  const activeProvider =
    auth.mode === "byok"
      ? "byok-gemini"
      : provider === "workers-ai"
        ? "workers-ai"
        : provider === "gemini"
          ? "gemini"
          : "none";
  const activeModel =
    activeProvider === "workers-ai"
      ? getActiveWorkersAiModelName(envRecord)
      : activeProvider === "byok-gemini" || activeProvider === "gemini"
        ? getActiveVisionModelName()
        : "";
  const serverTtsConfigured = isWorkersTtsAvailable(envRecord);
  const ttsModel = serverTtsConfigured
    ? getActiveWorkersTtsModelName(envRecord)
    : "";
  const publicFreeTier = String(env.AI_PUBLIC_FREE_TIER ?? "") === "true";
  const requiresAuth =
    !publicFreeTier &&
    (String(env.AI_REQUIRE_AUTH ?? "") !== "false" ||
      Boolean(env.AI_ACCESS_TOKEN || env.WORLD_WRITE_TOKEN));

  return Response.json(
    {
      authMode: auth.mode,
      requiresAuth,
      publicFreeTier,
      serverAiConfigured,
      serverTtsConfigured,
      activeProvider,
      activeModel,
      ttsModel,
      budget: {
        aiHourly: usage.aiHourly ?? 0,
        aiHourlyLimit: limits.aiHourlyLimit,
        aiDaily: usage.aiDaily ?? 0,
        aiDailyLimit: limits.aiDailyLimit,
        aiNeuronsDaily: usage.aiNeuronsDaily ?? 0,
        aiNeuronsDailyLimit: limits.aiNeuronsDailyLimit,
        ttsHourly: usage.ttsHourly ?? 0,
        ttsHourlyLimit: limits.ttsHourlyLimit,
        ttsDaily: usage.ttsDaily ?? 0,
        ttsDailyLimit: limits.ttsDailyLimit,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
};

export const handleAuthVerify = async (
  request: Request,
  env: Env,
): Promise<Response> => {
  const body = AuthVerifyBodySchema.safeParse(await readJson(request));
  if (!body.success) {
    return Response.json({ ok: false }, { status: 400 });
  }
  if (!matchesOwnerToken(body.data.token.trim(), env)) {
    return Response.json({ ok: false }, { status: 401 });
  }
  return Response.json(
    { ok: true, mode: "owner" as const },
    { headers: { "Cache-Control": "no-store" } },
  );
};

export const handleAiDecision = async (
  request: Request,
  env: Env,
): Promise<Response> => {
  const body = DecisionBodySchema.safeParse(await readJson(request));
  if (!body.success) return Response.json(INVALID, { status: 400 });
  const auth = await authorizeAiRequest(request.headers, env, {
    allowByok: true,
    allowPublicFreeTier: true,
  });
  const result = await generateAiActionAndChat(
    env,
    body.data.agentId,
    body.data.imageDataUrl,
    body.data.chatHistory,
    body.data.selfState,
    auth,
  );
  return Response.json(result);
};

export const handleAiChat = async (
  request: Request,
  env: Env,
): Promise<Response> => {
  const body = ChatBodySchema.safeParse(await readJson(request));
  if (!body.success) return Response.json(INVALID, { status: 400 });
  const auth = await authorizeAiRequest(request.headers, env, {
    allowByok: true,
    allowPublicFreeTier: true,
  });
  const result = await generateAiChatMessage(
    env,
    body.data.chatHistory,
    body.data.agentId,
    auth,
    body.data.memorySummary,
  );
  return Response.json(result);
};

// Shared per-message agent audio endpoint (`GET /api/tts/:messageId`).
// Checks Cloudflare Edge Cache first (zero DO wakeups for repeat/regional
// viewers), then delegates to EventHub's single-flight synthesizer so audio is
// created at most once globally across all clients for real AI agent messages.
export const handleGetTtsAudio = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  rawMessageId: string,
): Promise<Response> => {
  const messageId = decodeURIComponent(rawMessageId).trim();
  if (!TTS_MESSAGE_ID_RE.test(messageId)) {
    return Response.json(INVALID, { status: 400 });
  }

  const auth = await authorizeAiRequest(request.headers, env, {
    allowByok: true,
    allowPublicFreeTier: true,
  });
  if (auth.mode === "denied") {
    return Response.json(
      { ok: false, reason: "unauthorized" } satisfies ActionResult<never>,
      { status: 401 },
    );
  }

  const cache = getEdgeCache();
  let cacheKey: Request | undefined;
  if (cache) {
    try {
      cacheKey = new Request(
        `https://planeo-tts-cache.internal/v2/${encodeURIComponent(messageId)}`,
      );
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    } catch {
      // Fall through cleanly to the Durable Object cache/synthesizer.
    }
  }

  const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
  let result;
  try {
    result = await stub.getOrSynthesizeAgentAudio(messageId);
  } catch {
    return Response.json(
      { ok: false, reason: "unavailable" } satisfies ActionResult<never>,
      { status: 503 },
    );
  }

  if (!result.ok) {
    const status =
      result.reason === "not-found"
        ? 404
        : result.reason === "rate-limited"
          ? 429
          : result.reason === "invalid-input"
            ? 400
            : 503;
    return Response.json(result, {
      status,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const audioResponse = new Response(new Uint8Array(result.audio), {
    status: 200,
    headers: {
      "Content-Type": result.mimeType,
      "Cache-Control": `public, max-age=${TTS_CACHE_TTL_SECONDS}, immutable`,
      "X-Planeo-Voice": result.speaker,
    },
  });

  if (cache && cacheKey) {
    ctx.waitUntil(cache.put(cacheKey, audioResponse.clone()).catch(() => {}));
  }

  return audioResponse;
};

// Owner-only world reset: gathers drifted cubes and persistent AI agents back
// to the center gallery while preserving chat history, memories, and budgets.
export const handleWorldGather = async (
  request: Request,
  env: Env,
): Promise<Response> => {
  const auth = await authorizeAiRequest(request.headers, env, {
    allowByok: false,
    allowPublicFreeTier: false,
  });
  if (auth.mode !== "owner" && auth.mode !== "open") {
    return Response.json(
      { ok: false, reason: "unauthorized" } satisfies ActionResult<never>,
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
  const gathered = await stub.gatherWorld();
  return Response.json(gathered, {
    headers: { "Cache-Control": "no-store" },
  });
};
