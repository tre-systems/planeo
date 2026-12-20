import { describe, expect, it } from "vitest";

import {
  IDLE_PAUSE_MS,
  canUseServerTts,
  isAiLoopAllowed,
  isServerBudgetExhausted,
  useAiControlStore,
  type AiBudgetTelemetry,
} from "./aiControlStore";

const healthyBudget: AiBudgetTelemetry = {
  aiHourly: 5,
  aiHourlyLimit: 200,
  aiDaily: 20,
  aiDailyLimit: 400,
  aiNeuronsDaily: 120,
  aiNeuronsDailyLimit: 7500,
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

    // Exhausting daily Neurons halts free-tier loop cleanly.
    expect(
      isAiLoopAllowed({
        authMode: "free-tier",
        serverAiConfigured: true,
        budget: { ...healthyBudget, aiNeuronsDaily: 7500 },
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(false);

    // BYOK bypasses the server free-tier cap.
    expect(
      isAiLoopAllowed({
        authMode: "byok",
        serverAiConfigured: false,
        budget: { ...healthyBudget, aiNeuronsDaily: 7500 },
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(true);

    expect(
      isAiLoopAllowed({
        authMode: "byok",
        serverAiConfigured: false,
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

  it("detects hourly call, daily call, and daily Neuron budget exhaustion", () => {
    expect(isServerBudgetExhausted(null)).toBe(false);
    expect(isServerBudgetExhausted(healthyBudget)).toBe(false);
    expect(isServerBudgetExhausted({ ...healthyBudget, aiHourly: 200 })).toBe(
      true,
    );
    expect(isServerBudgetExhausted({ ...healthyBudget, aiDaily: 400 })).toBe(
      true,
    );
    expect(
      isServerBudgetExhausted({ ...healthyBudget, aiNeuronsDaily: 7500 }),
    ).toBe(true);
  });

  it("allows shared Workers AI Aura-1 TTS for all authorized modes within budget", () => {
    expect(
      canUseServerTts({
        authMode: "owner",
        serverTtsConfigured: true,
        budget: healthyBudget,
      }),
    ).toBe(true);
    expect(
      canUseServerTts({
        authMode: "free-tier",
        serverTtsConfigured: true,
        budget: healthyBudget,
      }),
    ).toBe(true);
    expect(
      canUseServerTts({
        authMode: "byok",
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
        budget: { ...healthyBudget, aiNeuronsDaily: 7500 },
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
