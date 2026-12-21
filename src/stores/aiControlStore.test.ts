import { describe, expect, it } from "vitest";

import {
  IDLE_PAUSE_MS,
  canFetchCachedServerTts,
  canUseServerTts,
  getTtsCapReason,
  getTtsCapTooltip,
  getVoiceControlState,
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
    // Cached server clips remain readable even while new synthesis is capped.
    expect(
      canFetchCachedServerTts({
        authMode: "free-tier",
        serverTtsConfigured: true,
      }),
    ).toBe(true);
    expect(
      canFetchCachedServerTts({
        authMode: "denied",
        serverTtsConfigured: true,
      }),
    ).toBe(false);
    expect(
      canFetchCachedServerTts({
        authMode: "free-tier",
        serverTtsConfigured: false,
      }),
    ).toBe(false);
  });

  it("distinguishes daily Neuron reserve, daily clip, and hourly clip voice caps with accurate tooltips", () => {
    expect(getTtsCapReason(null)).toBeNull();
    expect(getTtsCapReason(healthyBudget)).toBeNull();
    expect(getTtsCapTooltip(healthyBudget)).toBeUndefined();

    const hourlyCapped: AiBudgetTelemetry = {
      ...healthyBudget,
      ttsHourly: 100,
    };
    expect(getTtsCapReason(hourlyCapped)).toBe("hourly-clips");
    expect(getTtsCapTooltip(hourlyCapped)).toContain("Hourly voice clip cap");
    expect(getTtsCapTooltip(hourlyCapped)).toContain("100/100");
    expect(getTtsCapTooltip(hourlyCapped)).not.toContain("00:00 UTC");

    const dailyClipCapped: AiBudgetTelemetry = {
      ...healthyBudget,
      ttsHourly: 100,
      ttsDaily: 200,
    };
    expect(getTtsCapReason(dailyClipCapped)).toBe("daily-clips");
    expect(getTtsCapTooltip(dailyClipCapped)).toContain("Daily voice clip cap");
    expect(getTtsCapTooltip(dailyClipCapped)).toContain("00:00 UTC");

    const dailyNeuronCapped: AiBudgetTelemetry = {
      ...healthyBudget,
      aiNeuronsDaily: 7300,
      ttsHourly: 100,
      ttsDaily: 200,
    };
    expect(getTtsCapReason(dailyNeuronCapped)).toBe("daily-neurons");
    expect(getTtsCapTooltip(dailyNeuronCapped)).toContain("Daily voice slice");
    expect(getTtsCapTooltip(dailyNeuronCapped)).toContain("00:00 UTC");
  });

  it("keeps Voice On, Voice Cap, and Muted control state consistent across toggles", () => {
    const cappedBudget: AiBudgetTelemetry = {
      ...healthyBudget,
      aiNeuronsDaily: 7300,
    };

    // Active uncapped voice -> Muted -> Voice On
    const active = getVoiceControlState({
      isSpeechMuted: false,
      serverTtsConfigured: true,
      budget: healthyBudget,
    });
    expect(active).toMatchObject({
      mode: "on",
      label: "Voice On",
      ariaLabel: "Mute agent voices",
      ariaPressed: true,
      isCapped: false,
      tooltip: undefined,
    });

    const mutedUncapped = getVoiceControlState({
      isSpeechMuted: true,
      serverTtsConfigured: true,
      budget: healthyBudget,
    });
    expect(mutedUncapped).toMatchObject({
      mode: "muted",
      label: "Muted",
      ariaLabel: "Unmute agent voices",
      ariaPressed: false,
      isCapped: false,
    });

    // Voice Cap -> Muted -> Voice Cap (never flips back to Voice On while capped)
    const capped = getVoiceControlState({
      isSpeechMuted: false,
      serverTtsConfigured: true,
      budget: cappedBudget,
    });
    expect(capped).toMatchObject({
      mode: "capped",
      label: "Voice Cap",
      ariaLabel: "Mute agent voices",
      ariaPressed: true,
      isCapped: true,
      capReason: "daily-neurons",
    });
    expect(capped.tooltip).toContain("00:00 UTC");

    const mutedWhileCapped = getVoiceControlState({
      isSpeechMuted: true,
      serverTtsConfigured: true,
      budget: cappedBudget,
    });
    expect(mutedWhileCapped).toMatchObject({
      mode: "muted",
      label: "Muted",
      ariaLabel: "Unmute agent voices",
      ariaPressed: false,
      isCapped: true,
      capReason: "daily-neurons",
    });
    expect(mutedWhileCapped.tooltip).toContain("Agent voices muted");
    expect(mutedWhileCapped.tooltip).toContain("Daily voice slice");

    // Offline preview (serverTtsConfigured: false) stays Voice On even if budget looks full.
    expect(
      getVoiceControlState({
        isSpeechMuted: false,
        serverTtsConfigured: false,
        budget: cappedBudget,
      }).label,
    ).toBe("Voice On");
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
