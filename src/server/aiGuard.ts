// Server-side guard for the billable AI and TTS routes:
//
// - Durable Object SQLite accounting (`consumeDurableBudget`) enforces exact
//   rolling one-hour and 24-hour global caps across isolates and cold starts.
// - A per-agent minimum decision interval (`agentDecisionTooSoon`) enforces
//   the host's ~5 s pacing server-side.
// - `aiCallBlocked` stays exported for pure single-process / unit-test checks.
import { parseConfigInt } from "../domain/config";

import { tokensEqual } from "./tokenCompare";

import type { BudgetStatusSnapshot } from "./eventHub";
import type { ActionFailureReason } from "../domain/actionResult";

export const DEFAULT_AI_HOURLY_LIMIT = 120;
export const DEFAULT_AI_DAILY_LIMIT = 400;
export const DEFAULT_TTS_HOURLY_LIMIT = 60;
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

// Atomically checks and records a billable AI or TTS call in the single
// EventHub Durable Object's SQLite ledger (exact across isolates & cold starts).
export const consumeDurableBudget = async (
  env: Env,
  kind: "ai" | "tts",
): Promise<boolean> => {
  const limits = readBudgetLimits(env);
  const hourly = kind === "ai" ? limits.aiHourlyLimit : limits.ttsHourlyLimit;
  const daily = kind === "ai" ? limits.aiDailyLimit : limits.ttsDailyLimit;
  const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
  const result = await stub.consumeBudget(kind, hourly, daily);
  return result.allowed;
};

export const getDurableBudgetStatus = async (
  env: Env,
): Promise<BudgetStatusSnapshot> => {
  const stub = env.EVENT_HUB.get(env.EVENT_HUB.idFromName("global"));
  return stub.getBudgetStatus();
};

// Slightly looser than the client's DECISION_MAKING_INTERVAL_MS (5 s) so
// normal pacing never trips it.
const MIN_DECISION_INTERVAL_MS = 4000;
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
