// Pure speech playback decisions, presentation labels, and verified Web Speech
// fallback helpers for ChatMessage. Keeps neural vs local browser voice states
// honest when the server daily/hourly voice cap is reached.

export type SpeechStatus =
  | "idle"
  | "synthesizing"
  | "playing"
  | "blocked"
  | "played"
  | "capped"
  | "error";

export type SpeechOrigin = "server" | "browser" | null;

export type ManualSpeechPlan =
  | "replay-object-url"
  | "fetch-server"
  | "fetch-server-cached-only"
  | "browser-fallback";

export type AutoSpeechPlan = "fetch-server" | "silent-caption" | "skip";

export const BROWSER_SPEECH_START_TIMEOUT_MS = 1_200;

export const resolveManualSpeechPlan = (params: {
  hasCachedObjectUrl: boolean;
  isAgent: boolean;
  canUseServer: boolean;
  canCheckServerCache: boolean;
  serverCacheAlreadyMissed: boolean;
}): ManualSpeechPlan => {
  if (params.hasCachedObjectUrl) return "replay-object-url";
  if (!params.isAgent) return "browser-fallback";
  if (params.canUseServer) return "fetch-server";
  if (params.canCheckServerCache && !params.serverCacheAlreadyMissed) {
    return "fetch-server-cached-only";
  }
  return "browser-fallback";
};

export const resolveAutoSpeechPlan = (params: {
  isAgent: boolean;
  isSpeechMuted: boolean;
  canUseServer: boolean;
}): AutoSpeechPlan => {
  if (!params.isAgent) return "skip";
  if (params.isSpeechMuted) return "silent-caption";
  return params.canUseServer ? "fetch-server" : "silent-caption";
};

export interface SpeechButtonPresentation {
  text: string;
  ariaLabel: string;
  title: string | undefined;
  modifierClass: string;
  showSpinner: boolean;
  showBars: boolean;
  disabled: boolean;
}

export const getSpeechButtonPresentation = (params: {
  speechStatus: SpeechStatus;
  speechOrigin: SpeechOrigin;
  speakerName: string;
  isAgent: boolean;
  isTtsCapped: boolean;
  capTooltip: string | undefined;
}): SpeechButtonPresentation => {
  const {
    speechStatus,
    speechOrigin,
    speakerName,
    isAgent,
    isTtsCapped,
    capTooltip,
  } = params;
  const isLocalAgentVoice = isAgent && speechOrigin === "browser";

  if (speechStatus === "synthesizing") {
    return {
      text: "Voice",
      ariaLabel: `Loading voice for ${speakerName}`,
      title: "Loading voice…",
      modifierClass: "",
      showSpinner: true,
      showBars: false,
      disabled: true,
    };
  }

  if (speechStatus === "playing") {
    if (isLocalAgentVoice) {
      return {
        text: "Local · Stop",
        ariaLabel: `Stop local browser voice from ${speakerName}`,
        title: capTooltip
          ? `Playing local browser voice — ${capTooltip}`
          : "Playing local browser voice",
        modifierClass: " speech-btn--playing speech-btn--local",
        showSpinner: false,
        showBars: true,
        disabled: false,
      };
    }
    return {
      text: "Stop",
      ariaLabel: `Stop voice from ${speakerName}`,
      title: isAgent ? "Stop shared neural voice" : "Stop voice",
      modifierClass: " speech-btn--playing",
      showSpinner: false,
      showBars: true,
      disabled: false,
    };
  }

  if (speechStatus === "capped") {
    const capReasonText =
      capTooltip ?? "Shared neural voice cap reached — resets at 00:00 UTC";
    return {
      text: "Voice cap",
      ariaLabel: `${speakerName} voice unavailable — ${capReasonText}`,
      title: capReasonText,
      modifierClass: " speech-btn--capped",
      showSpinner: false,
      showBars: false,
      disabled: false,
    };
  }

  if (speechStatus === "blocked") {
    return {
      text: "▶ Play",
      ariaLabel: `Play blocked voice from ${speakerName}`,
      title: "Browser blocked autoplay — click to play",
      modifierClass: " speech-btn--blocked",
      showSpinner: false,
      showBars: false,
      disabled: false,
    };
  }

  if (speechStatus === "error") {
    return {
      text: "Voice off",
      ariaLabel: `Retry voice from ${speakerName}`,
      title: "Voice playback unavailable in this browser",
      modifierClass: " speech-btn--error",
      showSpinner: false,
      showBars: false,
      disabled: false,
    };
  }

  if (speechStatus === "played") {
    if (isLocalAgentVoice) {
      return {
        text: "↻ Local",
        ariaLabel: `Replay local browser voice from ${speakerName}`,
        title: capTooltip
          ? `Replay with local browser voice — ${capTooltip}`
          : "Replay with local browser voice",
        modifierClass: " speech-btn--local",
        showSpinner: false,
        showBars: false,
        disabled: false,
      };
    }
    return {
      text: "↻ Replay",
      ariaLabel: `Replay voice from ${speakerName}`,
      title: isAgent ? "Replay shared neural voice" : "Replay voice",
      modifierClass: "",
      showSpinner: false,
      showBars: false,
      disabled: false,
    };
  }

  // Idle state: keep button compact, but disclose active cap via tooltip and
  // subtle styling on AI messages so visitors know why server audio may not play.
  if (isAgent && isTtsCapped) {
    const capReasonText =
      capTooltip ?? "Shared voice cap active — resets at 00:00 UTC";
    return {
      text: "▶ Voice",
      ariaLabel: `Play cached or local voice from ${speakerName}`,
      title: `${capReasonText} — click to play cached clip or local browser voice`,
      modifierClass: " speech-btn--capped-idle",
      showSpinner: false,
      showBars: false,
      disabled: false,
    };
  }

  return {
    text: "▶ Voice",
    ariaLabel: `Play voice from ${speakerName}`,
    title: undefined,
    modifierClass: "",
    showSpinner: false,
    showBars: false,
    disabled: false,
  };
};

export interface SpeechUtteranceLike {
  pitch: number;
  rate: number;
  onstart: ((ev: never) => unknown) | null;
  onend: ((ev: never) => unknown) | null;
  onerror: ((ev: never) => unknown) | null;
}

export interface SpeechSynthesisLike<U extends SpeechUtteranceLike> {
  speak(utterance: U): void;
  cancel(): void;
}

export interface BrowserSpeechHandle {
  cancel(): void;
}

// Runs Web Speech synthesis with honest playback verification:
// - Waits for `onstart` before reporting active playback (never fakes "playing"
//   or "played" if the browser silently drops or immediately ends an utterance).
// - Ignores `canceled` / `interrupted` errors caused by our own stop/interrupt.
// - Times out cleanly if a browser queues `speak()` without ever firing `onstart`.
export const startVerifiedBrowserSpeech = <
  U extends SpeechUtteranceLike,
>(options: {
  text: string;
  pitch: number;
  rate?: number;
  startTimeoutMs?: number;
  synthesis: SpeechSynthesisLike<U>;
  createUtterance: (text: string) => U;
  onStart: () => void;
  onEnd: () => void;
  onBlocked: () => void;
  onUnavailable: () => void;
}): BrowserSpeechHandle => {
  const {
    text,
    pitch,
    rate = 1.0,
    startTimeoutMs = BROWSER_SPEECH_START_TIMEOUT_MS,
    synthesis,
    createUtterance,
    onStart,
    onEnd,
    onBlocked,
    onUnavailable,
  } = options;

  let didStart = false;
  let cancelled = false;
  let settled = false;
  let startTimer: ReturnType<typeof setTimeout> | null = null;

  const clearStartTimer = () => {
    if (startTimer !== null) {
      clearTimeout(startTimer);
      startTimer = null;
    }
  };

  const utterance = createUtterance(text);
  utterance.pitch = pitch;
  utterance.rate = rate;

  utterance.onstart = () => {
    if (cancelled || settled) return;
    clearStartTimer();
    didStart = true;
    onStart();
  };

  utterance.onend = () => {
    clearStartTimer();
    if (cancelled || settled) return;
    settled = true;
    // Some headless or voiceless browsers fire `onend` synchronously without
    // ever firing `onstart` or producing audio. Report unavailable instead of
    // misleadingly flipping the UI to "played".
    if (!didStart) {
      onUnavailable();
      return;
    }
    onEnd();
  };

  utterance.onerror = (event?: { error?: string }) => {
    clearStartTimer();
    if (cancelled || settled) return;
    const code = event?.error;
    if (code === "canceled" || code === "interrupted") {
      settled = true;
      return;
    }
    settled = true;
    if (code === "not-allowed") {
      onBlocked();
      return;
    }
    onUnavailable();
  };

  if (startTimeoutMs > 0) {
    startTimer = setTimeout(() => {
      startTimer = null;
      if (cancelled || settled || didStart) return;
      settled = true;
      try {
        synthesis.cancel();
      } catch {
        // Ignore cancel errors in restricted environments.
      }
      onUnavailable();
    }, startTimeoutMs);
  }

  try {
    synthesis.cancel();
    synthesis.speak(utterance);
  } catch {
    clearStartTimer();
    if (!settled) {
      settled = true;
      onUnavailable();
    }
  }

  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      clearStartTimer();
      try {
        synthesis.cancel();
      } catch {
        // Ignore cancel errors in restricted environments.
      }
    },
  };
};
