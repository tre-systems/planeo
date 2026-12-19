import { describe, expect, it } from "vitest";

import {
  IDLE_PAUSE_MS,
  canUseServerTts,
  isAiLoopAllowed,
  useAiControlStore,
} from "./aiControlStore";

describe("aiControlStore helpers", () => {
  it("gates the AI loop on auth mode, server key availability, and pause flags", () => {
    expect(
      isAiLoopAllowed({
        authMode: "denied",
        serverAiConfigured: true,
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(false);

    expect(
      isAiLoopAllowed({
        authMode: "owner",
        serverAiConfigured: false,
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(false);

    expect(
      isAiLoopAllowed({
        authMode: "owner",
        serverAiConfigured: true,
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(true);

    expect(
      isAiLoopAllowed({
        authMode: "byok",
        serverAiConfigured: false,
        isPaused: false,
        isIdlePaused: false,
      }),
    ).toBe(true);

    expect(
      isAiLoopAllowed({
        authMode: "byok",
        serverAiConfigured: false,
        isPaused: true,
        isIdlePaused: false,
      }),
    ).toBe(false);

    expect(
      isAiLoopAllowed({
        authMode: "owner",
        serverAiConfigured: true,
        isPaused: false,
        isIdlePaused: true,
      }),
    ).toBe(false);
  });

  it("allows server TTS only for owner or open modes when configured", () => {
    expect(
      canUseServerTts({ authMode: "owner", serverTtsConfigured: true }),
    ).toBe(true);
    expect(
      canUseServerTts({ authMode: "byok", serverTtsConfigured: true }),
    ).toBe(false);
    expect(
      canUseServerTts({ authMode: "denied", serverTtsConfigured: true }),
    ).toBe(false);
    expect(
      canUseServerTts({ authMode: "open", serverTtsConfigured: false }),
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
