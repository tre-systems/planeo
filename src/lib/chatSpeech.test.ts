import { describe, expect, it, vi } from "vitest";

import {
  getSpeechButtonPresentation,
  resolveAutoSpeechPlan,
  resolveManualSpeechPlan,
  startVerifiedBrowserSpeech,
  type SpeechSynthesisLike,
} from "./chatSpeech";

interface FakeUtterance {
  pitch: number;
  rate: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
}

const createFakeSynthesis = () => {
  const utterances: FakeUtterance[] = [];
  const synthesis: SpeechSynthesisLike<FakeUtterance> = {
    speak: vi.fn((utterance) => {
      utterances.push(utterance);
    }),
    cancel: vi.fn(),
  };
  const createUtterance = (): FakeUtterance => ({
    pitch: 1,
    rate: 1,
    onstart: null,
    onend: null,
    onerror: null,
  });
  return { synthesis, utterances, createUtterance };
};

describe("chatSpeech playback planning", () => {
  it("routes manual clicks through cached clip, server cache check when capped, then browser fallback", () => {
    expect(
      resolveManualSpeechPlan({
        hasCachedObjectUrl: true,
        isAgent: true,
        canUseServer: false,
        canCheckServerCache: true,
        serverCacheAlreadyMissed: true,
      }),
    ).toBe("replay-object-url");

    expect(
      resolveManualSpeechPlan({
        hasCachedObjectUrl: false,
        isAgent: false,
        canUseServer: true,
        canCheckServerCache: true,
        serverCacheAlreadyMissed: false,
      }),
    ).toBe("browser-fallback");

    expect(
      resolveManualSpeechPlan({
        hasCachedObjectUrl: false,
        isAgent: true,
        canUseServer: true,
        canCheckServerCache: true,
        serverCacheAlreadyMissed: false,
      }),
    ).toBe("fetch-server");

    // When capped, first manual click checks server cache without spending Neurons.
    expect(
      resolveManualSpeechPlan({
        hasCachedObjectUrl: false,
        isAgent: true,
        canUseServer: false,
        canCheckServerCache: true,
        serverCacheAlreadyMissed: false,
      }),
    ).toBe("fetch-server-cached-only");

    // After a confirmed cache miss while capped, subsequent clicks skip redundant 429s.
    expect(
      resolveManualSpeechPlan({
        hasCachedObjectUrl: false,
        isAgent: true,
        canUseServer: false,
        canCheckServerCache: true,
        serverCacheAlreadyMissed: true,
      }),
    ).toBe("browser-fallback");

    // Offline preview skips server fetches entirely.
    expect(
      resolveManualSpeechPlan({
        hasCachedObjectUrl: false,
        isAgent: true,
        canUseServer: false,
        canCheckServerCache: false,
        serverCacheAlreadyMissed: false,
      }),
    ).toBe("browser-fallback");
  });

  it("never calls server TTS on auto-play when muted or voice-capped", () => {
    expect(
      resolveAutoSpeechPlan({
        isAgent: false,
        isSpeechMuted: false,
        canUseServer: true,
      }),
    ).toBe("skip");
    expect(
      resolveAutoSpeechPlan({
        isAgent: true,
        isSpeechMuted: true,
        canUseServer: true,
      }),
    ).toBe("silent-caption");
    expect(
      resolveAutoSpeechPlan({
        isAgent: true,
        isSpeechMuted: false,
        canUseServer: false,
      }),
    ).toBe("silent-caption");
    expect(
      resolveAutoSpeechPlan({
        isAgent: true,
        isSpeechMuted: false,
        canUseServer: true,
      }),
    ).toBe("fetch-server");
  });
});

describe("getSpeechButtonPresentation", () => {
  const dailyTip =
    "Daily voice slice reached — live captions stay active until 00:00 UTC";

  it("distinguishes server Replay, browser Local fallback, and Voice cap honestly", () => {
    const serverReplay = getSpeechButtonPresentation({
      speechStatus: "played",
      speechOrigin: "server",
      speakerName: "Orion",
      isAgent: true,
      isTtsCapped: true,
      capTooltip: dailyTip,
    });
    expect(serverReplay.text).toBe("↻ Replay");
    expect(serverReplay.title).toContain("shared neural voice");

    const localReplay = getSpeechButtonPresentation({
      speechStatus: "played",
      speechOrigin: "browser",
      speakerName: "Orion",
      isAgent: true,
      isTtsCapped: true,
      capTooltip: dailyTip,
    });
    expect(localReplay.text).toBe("↻ Local");
    expect(localReplay.modifierClass).toContain("speech-btn--local");
    expect(localReplay.title).toContain(dailyTip);

    const localPlaying = getSpeechButtonPresentation({
      speechStatus: "playing",
      speechOrigin: "browser",
      speakerName: "Nova",
      isAgent: true,
      isTtsCapped: true,
      capTooltip: dailyTip,
    });
    expect(localPlaying.text).toBe("Local · Stop");
    expect(localPlaying.showBars).toBe(true);
    expect(localPlaying.modifierClass).toContain("speech-btn--playing");
    expect(localPlaying.modifierClass).toContain("speech-btn--local");

    const cappedUnavailable = getSpeechButtonPresentation({
      speechStatus: "capped",
      speechOrigin: null,
      speakerName: "Vega",
      isAgent: true,
      isTtsCapped: true,
      capTooltip: dailyTip,
    });
    expect(cappedUnavailable.text).toBe("Voice cap");
    expect(cappedUnavailable.modifierClass).toContain("speech-btn--capped");
    expect(cappedUnavailable.title).toBe(dailyTip);

    const cappedIdle = getSpeechButtonPresentation({
      speechStatus: "idle",
      speechOrigin: null,
      speakerName: "Orion",
      isAgent: true,
      isTtsCapped: true,
      capTooltip: dailyTip,
    });
    expect(cappedIdle.text).toBe("▶ Voice");
    expect(cappedIdle.modifierClass).toContain("speech-btn--capped-idle");
    expect(cappedIdle.title).toContain(dailyTip);

    // Human messages always use browser speech so Replay is accurate.
    const humanReplay = getSpeechButtonPresentation({
      speechStatus: "played",
      speechOrigin: "browser",
      speakerName: "Alice",
      isAgent: false,
      isTtsCapped: true,
      capTooltip: dailyTip,
    });
    expect(humanReplay.text).toBe("↻ Replay");
  });
});

describe("startVerifiedBrowserSpeech", () => {
  it("reports onStart and onEnd only when synthesis genuinely starts", () => {
    const fake = createFakeSynthesis();
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onBlocked = vi.fn();
    const onUnavailable = vi.fn();

    startVerifiedBrowserSpeech({
      text: "Hello from Orion",
      pitch: 1.0,
      synthesis: fake.synthesis,
      createUtterance: fake.createUtterance,
      onStart,
      onEnd,
      onBlocked,
      onUnavailable,
    });

    expect(fake.synthesis.cancel).toHaveBeenCalledTimes(1);
    expect(fake.utterances).toHaveLength(1);
    const u = fake.utterances[0];
    u.onstart?.();
    u.onend?.();

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onBlocked).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it("treats silent onend without onstart as unavailable instead of played", () => {
    const fake = createFakeSynthesis();
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onBlocked = vi.fn();
    const onUnavailable = vi.fn();

    startVerifiedBrowserSpeech({
      text: "Silent headless browser utterance",
      pitch: 1.0,
      synthesis: fake.synthesis,
      createUtterance: fake.createUtterance,
      onStart,
      onEnd,
      onBlocked,
      onUnavailable,
    });

    // Browser fires onend without ever firing onstart.
    fake.utterances[0].onend?.();

    expect(onStart).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it("times out cleanly as unavailable if synthesis never starts", () => {
    vi.useFakeTimers();
    try {
      const fake = createFakeSynthesis();
      const onUnavailable = vi.fn();

      startVerifiedBrowserSpeech({
        text: "Hung utterance",
        pitch: 1.0,
        startTimeoutMs: 1000,
        synthesis: fake.synthesis,
        createUtterance: fake.createUtterance,
        onStart: vi.fn(),
        onEnd: vi.fn(),
        onBlocked: vi.fn(),
        onUnavailable,
      });

      vi.advanceTimersByTime(1000);
      expect(onUnavailable).toHaveBeenCalledTimes(1);
      expect(fake.synthesis.cancel).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores canceled/interrupted errors and distinguishes not-allowed from unavailable", () => {
    const fake = createFakeSynthesis();
    const onBlocked = vi.fn();
    const onUnavailable = vi.fn();

    const handle = startVerifiedBrowserSpeech({
      text: "Cancelled speech",
      pitch: 1.0,
      synthesis: fake.synthesis,
      createUtterance: fake.createUtterance,
      onStart: vi.fn(),
      onEnd: vi.fn(),
      onBlocked,
      onUnavailable,
    });
    fake.utterances[0].onerror?.({ error: "canceled" });
    handle.cancel();
    expect(onBlocked).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();

    startVerifiedBrowserSpeech({
      text: "Blocked speech",
      pitch: 1.0,
      synthesis: fake.synthesis,
      createUtterance: fake.createUtterance,
      onStart: vi.fn(),
      onEnd: vi.fn(),
      onBlocked,
      onUnavailable,
    });
    fake.utterances[1].onerror?.({ error: "not-allowed" });
    expect(onBlocked).toHaveBeenCalledTimes(1);
    expect(onUnavailable).not.toHaveBeenCalled();

    startVerifiedBrowserSpeech({
      text: "Unsupported speech",
      pitch: 1.0,
      synthesis: fake.synthesis,
      createUtterance: fake.createUtterance,
      onStart: vi.fn(),
      onEnd: vi.fn(),
      onBlocked,
      onUnavailable,
    });
    fake.utterances[2].onerror?.({ error: "synthesis-unavailable" });
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });
});
