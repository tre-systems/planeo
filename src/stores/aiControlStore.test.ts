import { describe, expect, it } from "vitest";

import {
  IDLE_PAUSE_MS,
  canUseServerTts,
  isAiLoopAllowed,
  isServerBudgetExhausted,
  isTtsBudgetExhausted,
  useAiControlStore,
  type AiBudgetTelemetry,
} from "./aiControlStore";

const healthyBudget: AiBudgetTelemetry = {
  aiHourly: 5,
  aiHourlyLimit: 200,
  aiDaily: 20,
  aiDailyLimit: 400,
  aiNeuronsDaily: 120,
  aiNeuronsDailyLimit: 8500,
  ttsHourly: 0,
  ttsHourlyLimit: 100,
  ttsDaily: 0,
  ttsDailyLimit: 200,
};

describe("aiControlStore helpers", () => {
  it("gates the AI loop on auth mode, provider availability, budget, and pause flags", () => {
    expect(
      isAiLoopAllowed({
        authMode: "denied",
        serverAiConfigured: true,
        budget: healthyBudget,
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(false);

    expect(
      isAiLoopAllowed({
        authMode: "free-tier",
        serverAiConfigured: true,
        budget: healthyBudget,
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(true);

    // Exhausting daily Neurons (including remaining < minimum 25-Neuron AI reservation) halts loop.
    expect(
      isAiLoopAllowed({
        authMode: "free-tier",
        serverAiConfigured: true,
        budget: { ...healthyBudget, aiNeuronsDaily: 8482 },
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(false);

    expect(
      isAiLoopAllowed({
        authMode: "owner",
        serverAiConfigured: true,
        budget: healthyBudget,
        isPaused: true,
        isIdlePaused: false,
      }),
    ).toBe(false);

    expect(
      isAiLoopAllowed({
        authMode: "owner",
        serverAiConfigured: true,
        budget: healthyBudget,
        isPaused: false,
        isIdlePaused: true,
      }),
    ).toBe(false);
  });

  it("detects hourly, daily, and reservation-aware Neuron budget exhaustion", () => {
    expect(isServerBudgetExhausted(null)).toBe(false);
    expect(isServerBudgetExhausted(healthyBudget)).toBe(false);
    expect(isServerBudgetExhausted({ ...healthyBudget, aiHourly: 200 })).toBe(
      true,
    );
    expect(isServerBudgetExhausted({ ...healthyBudget, aiDaily: 400 })).toBe(
      true,
    );
    // 8,475 + 25 = 8,500 (still fits one turn); 8,476 + 25 > 8,500 (exhausted).
    expect(
      isServerBudgetExhausted({ ...healthyBudget, aiNeuronsDaily: 8475 }),
    ).toBe(false);
    expect(
      isServerBudgetExhausted({ ...healthyBudget, aiNeuronsDaily: 8476 }),
    ).toBe(true);
  });

  it("reserves 1,200 daily Neurons for AI reasoning so TTS caps out first cleanly", () => {
    // With 8,500 daily limit and 1,200 AI reserve, TTS ceiling is 7,300.
    // At 7,250 Neurons, TTS (120 reservation) is exhausted, while AI reasoning still has 1,250 Neurons left.
    const voiceCappedBudget = { ...healthyBudget, aiNeuronsDaily: 7250 };
    expect(isTtsBudgetExhausted(voiceCappedBudget)).toBe(true);
    expect(isServerBudgetExhausted(voiceCappedBudget)).toBe(false);

    expect(
      canUseServerTts({
        authMode: "free-tier",
        serverTtsConfigured: true,
        budget: voiceCappedBudget,
      }),
    ).toBe(false);

    expect(
      canUseServerTts({
        authMode: "free-tier",
        serverTtsConfigured: true,
        budget: healthyBudget,
      }),
    ).toBe(true);
    expect(
      canUseServerTts({
        authMode: "owner",
        serverTtsConfigured: true,
        budget: healthyBudget,
      }),
    ).toBe(true);
    expect(
      canUseServerTts({
        authMode: "denied",
        serverTtsConfigured: true,
        budget: healthyBudget,
      }),
    ).toBe(false);
    expect(
      canUseServerTts({
        authMode: "open",
        serverTtsConfigured: false,
        budget: healthyBudget,
      }),
    ).toBe(false);
    expect(
      canUseServerTts({
        authMode: "free-tier",
        serverTtsConfigured: true,
        budget: { ...healthyBudget, ttsHourly: 100 },
      }),
    ).toBe(false);
  });

  it("auto-pauses after IDLE_PAUSE_MS and wakes on activity", () => {
    const start = 10_000;
    useAiControlStore.setState({
      lastActivityAt: start,
      isIdlePaused: false,
    });
    useAiControlStore.getState().checkIdle(start + IDLE_PAUSE_MS - 1);
    expect(useAiControlStore.getState().isIdlePaused).toBe(false);

    useAiControlStore.getState().checkIdle(start + IDLE_PAUSE_MS);
    expect(useAiControlStore.getState().isIdlePaused).toBe(true);

    useAiControlStore.getState().recordActivity(start + IDLE_PAUSE_MS + 500);
    expect(useAiControlStore.getState().isIdlePaused).toBe(false);
  });
});
