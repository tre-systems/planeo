// HTTP handlers for the Worker's billable API and auth-status routes. Every
// route parses its body at the boundary, resolves authorization via auth.ts
// (fail-closed by default), and returns ActionResult JSON.
import { z } from "zod";

import { AgentSelfStateSchema } from "../domain/aiAction";
import { MessageSchema } from "../domain/message";

import { generateAiActionAndChat, generateAiChatMessage } from "./ai";
import { getDurableBudgetStatus, readBudgetLimits } from "./aiGuard";
import { authorizeAiRequest, matchesOwnerToken } from "./auth";
import { synthesizeSpeech } from "./tts";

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
  imageDataUrl: z.string(),
  chatHistory: z.array(MessageSchema).max(20),
  selfState: AgentSelfStateSchema,
});

const ChatBodySchema = z.object({
  agentId: z.string().min(1),
  chatHistory: z.array(MessageSchema).max(20),
  memorySummary: z.string().max(400).optional(),
});

const TtsBodySchema = z.object({
  text: z.string(),
  userId: z.string(),
});

const AuthVerifyBodySchema = z.object({
  token: z.string().min(1).max(256),
});

export const handleAiStatus = async (
  request: Request,
  env: Env,
): Promise<Response> => {
  const auth = await authorizeAiRequest(request.headers, env, {
    allowByok: true,
  });
  const limits = readBudgetLimits(env);
  const usage = await getDurableBudgetStatus(env);
  const serverAiConfigured = Boolean(process.env["GOOGLE_AI_API_KEY"]);
  const serverTtsConfigured =
    process.env["TTS_ENABLED"] !== "false" &&
    Boolean(process.env["GOOGLE_APP_CREDS_JSON"]);
  const requiresAuth =
    String(env.AI_REQUIRE_AUTH) !== "false" ||
    Boolean(env.AI_ACCESS_TOKEN || env.WORLD_WRITE_TOKEN);

  return Response.json(
    {
      authMode: auth.mode,
      requiresAuth,
      serverAiConfigured,
      serverTtsConfigured,
      budget: {
        aiHourly: usage.aiHourly,
        aiHourlyLimit: limits.aiHourlyLimit,
        aiDaily: usage.aiDaily,
        aiDailyLimit: limits.aiDailyLimit,
        ttsHourly: usage.ttsHourly,
        ttsHourlyLimit: limits.ttsHourlyLimit,
        ttsDaily: usage.ttsDaily,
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

export const handleTts = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> => {
  const body = TtsBodySchema.safeParse(await readJson(request));
  if (!body.success) return Response.json(INVALID, { status: 400 });
  // TTS calls server-billed Google Cloud — never allow anonymous or BYOK Gemini keys.
  const auth = await authorizeAiRequest(request.headers, env, {
    allowByok: false,
  });
  const result = await synthesizeSpeech(env, ctx, body.data, auth);
  return Response.json(result);
};
