// Server-side guard for the billable AI and TTS routes:
//
// - Durable Object SQLite accounting (`consumeDurableBudget`) enforces exact
//   rolling one-hour call caps, rolling 24-hour call caps, rolling 24-hour
//   Workers AI Neuron caps (staying safely under Cloudflare's 10,000 free
//   Neurons/day allowance), and global per-agent cooldowns across isolates.
// - `aiCallBlocked` stays exported for pure single-process / unit-test checks.
import { parseConfigInt } from "../domain/config";
import { DEFAULT_AI_NEURONS_DAILY_LIMIT } from "../domain/realtimeConstants";

import { tokensEqual } from "./tokenCompare";

import type { BudgetConsumeResult, BudgetStatusSnapshot } from "./eventHub";
import type { ActionFailureReason } from "../domain/actionResult";

export const DEFAULT_AI_HOURLY_LIMIT = 200;
export const DEFAULT_AI_DAILY_LIMIT = 400;
export { DEFAULT_AI_NEURONS_DAILY_LIMIT };
export const DEFAULT_TTS_HOURLY_LIMIT = 100;
export const DEFAULT_TTS_DAILY_LIMIT = 200;

const AI_RATE_WINDOW_MS = 60 * 60 * 1000;
const aiCallTimes: number[] = [];

export const readBudgetLimits = (env?: Partial<Env>) => ({
  aiHourlyLimit: parseConfigInt(
    env?.RATE_LIMIT_AI_HOURLY ?? process.env["RATE_LIMIT_AI_HOURLY"],
    DEFAULT_AI_HOURLY_LIMIT,
  ),
  aiDailyLimit: parseConfigInt(
    env?.RATE_LIMIT_AI_DAILY ?? process.env["RATE_LIMIT_AI_DAILY"],
    DEFAULT_AI_DAILY_LIMIT,
  ),
  aiNeuronsDailyLimit: parseConfigInt(
    env?.RATE_LIMIT_AI_NEURONS_DAILY ??
      process.env["RATE_LIMIT_AI_NEURONS_DAILY"],
    DEFAULT_AI_NEURONS_DAILY_LIMIT,
  ),
  ttsHourlyLimit: parseConfigInt(
    env?.RATE_LIMIT_TTS_HOURLY ?? process.env["RATE_LIMIT_TTS_HOURLY"],
    DEFAULT_TTS_HOURLY_LIMIT,
  ),
  ttsDailyLimit: parseConfigInt(
    env?.RATE_LIMIT_TTS_DAILY ?? process.env["RATE_LIMIT_TTS_DAILY"],
    DEFAULT_TTS_DAILY_LIMIT,
  ),
});

// Pure/in-memory budget + token guard (used in unit tests and as fallback).
export const aiCallBlocked = (
  writeToken?: string,
): ActionFailureReason | undefined => {
  const required =
    process.env["AI_ACCESS_TOKEN"] || process.env["WORLD_WRITE_TOKEN"] || "";
  if (required && !tokensEqual(writeToken, required)) {
    return "unauthorized";
  }

  const limit = parseConfigInt(
    process.env["RATE_LIMIT_AI_HOURLY"],
    DEFAULT_AI_HOURLY_LIMIT,
  );
  const cutoff = Date.now() - AI_RATE_WINDOW_MS;
  while (aiCallTimes.length > 0 && aiCallTimes[0] < cutoff) {
    aiCallTimes.shift();
  }
  if (aiCallTimes.length >= limit) {
    return "rate-limited";
  }
  aiCallTimes.push(Date.now());
  return undefined;
};

// Atomically checks and reserves a billable AI or TTS slot (plus pessimistic
// Workers AI Neurons and global cooldown) in the single EventHub Durable
// Object's SQLite ledger (exact across isolates & cold starts).
export const consumeDurableBudget = async (
  env: Env,
  kind: "ai" | "tts",
  options?: {
    estimatedNeurons?: number;
    cooldownKey?: string;
    cooldownMs?: number;
  },
): Promise<BudgetConsumeResult> => {
  const limits = readBudgetLimits(env);
  const hourlyLimit =
    kind === "ai" ? limits.aiHourlyLimit : limits.ttsHourlyLimit;
  const dailyLimit = kind === "ai" ? limits.aiDailyLimit : limits.ttsDailyLimit;
  const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
  try {
    return await stub.consumeBudgetV2({
      kind,
      hourlyLimit,
      dailyLimit,
      neuronDailyLimit: limits.aiNeuronsDailyLimit,
      estimatedNeurons: options?.estimatedNeurons ?? 0,
      cooldownKey: options?.cooldownKey,
      cooldownMs: options?.cooldownMs,
    });
  } catch {
    // During Cloudflare's up-to-5-minute rolling DO code update window, an
    // active DO from the prior deployment only exposes the legacy 3-arg
    // consumeBudget(kind, hourlyLimit, dailyLimit). Fall back cleanly so hourly
    // and daily SQLite caps still hold without throwing.
    const legacy = await stub.consumeBudget(kind, hourlyLimit, dailyLimit);
    return {
      allowed: legacy.allowed,
      hourlyUsed: legacy.hourlyUsed ?? 0,
      dailyUsed: legacy.dailyUsed ?? 0,
      dailyNeurons: legacy.dailyNeurons ?? 0,
    };
  }
};

// Updates the pessimistic Neuron reservation with the exact `usage.neurons`
// returned by Cloudflare Workers AI. Best-effort so a storage error never
// discards an already-generated response.
export const reconcileDurableNeurons = async (
  env: Env,
  entryId: number | undefined,
  actualNeurons: number,
): Promise<void> => {
  if (!entryId) return;
  try {
    const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
    await stub.reconcileBudgetNeurons(entryId, actualNeurons);
  } catch {
    // Keep the pessimistic reservation on failure — safer than under-counting.
  }
};

export const getDurableBudgetStatus = async (
  env: Env,
): Promise<BudgetStatusSnapshot> => {
  const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
  return stub.getBudgetStatus();
};

// Local fast-path per-agent cadence floor (in addition to the global DO
// cooldown). Slightly looser than the client's 10 s pacing.
const MIN_DECISION_INTERVAL_MS = 7500;
const lastDecisionAt = new Map<string, number>();

// Per-agent decision cadence floor. Returns true (and does not record the
// call) when the agent decided too recently.
export const agentDecisionTooSoon = (agentId: string): boolean => {
  const now = Date.now();
  const last = lastDecisionAt.get(agentId);
  if (last !== undefined && now - last < MIN_DECISION_INTERVAL_MS) {
    return true;
  }
  lastDecisionAt.set(agentId, now);
  return false;
};
