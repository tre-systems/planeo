// Runtime AI status, free-tier budget telemetry, and idle-pause state.
import { create } from "zustand";

import {
  MIN_AI_RESERVATION_NEURONS,
  MIN_TTS_RESERVATION_NEURONS,
  TTS_AI_NEURON_RESERVE,
} from "@/domain/realtimeConstants";
import { exposeStoreForDebug } from "@/lib/exposeStore";

export type ClientAiAuthMode = "owner" | "free-tier" | "open" | "denied";

export type ActiveAiProvider = "workers-ai" | "none";

export interface AiBudgetTelemetry {
  aiHourly: number;
  aiHourlyLimit: number;
  aiDaily: number;
  aiDailyLimit: number;
  aiNeuronsDaily: number;
  aiNeuronsDailyLimit: number;
  ttsHourly: number;
  ttsHourlyLimit: number;
  ttsDaily: number;
  ttsDailyLimit: number;
}

// Auto-pause active AI loops after 3 minutes without human interaction so an
// abandoned tab never drains the shared free-tier daily Neuron budget.
export const IDLE_PAUSE_MS = 3 * 60 * 1000;

export interface AiControlState {
  authMode: ClientAiAuthMode;
  requiresAuth: boolean;
  publicFreeTier: boolean;
  serverAiConfigured: boolean;
  serverTtsConfigured: boolean;
  activeProvider: ActiveAiProvider;
  activeModel: string;
  ttsModel: string;
  statusLoaded: boolean;
  budget: AiBudgetTelemetry | null;
  isPaused: boolean;
  isIdlePaused: boolean;
  lastActivityAt: number;
}

interface AiControlActions {
  recordActivity: (now?: number) => void;
  checkIdle: (now?: number) => void;
  togglePaused: () => void;
  applyStatus: (status: {
    authMode: ClientAiAuthMode;
    requiresAuth: boolean;
    publicFreeTier?: boolean;
    serverAiConfigured: boolean;
    serverTtsConfigured: boolean;
    activeProvider?: ActiveAiProvider;
    activeModel?: string;
    ttsModel?: string;
    budget: AiBudgetTelemetry;
  }) => void;
}

// Match the EventHub DO's exact upfront reservation thresholds so the HUD
// reports a daily cap as soon as remaining Neurons can no longer fit a turn
// (e.g., 8,482 / 8,500) instead of falsely displaying "AI Live".
export const isServerBudgetExhausted = (
  budget: AiBudgetTelemetry | null,
): boolean => {
  if (!budget) return false;
  if ((budget.aiHourly ?? 0) >= (budget.aiHourlyLimit ?? 0)) return true;
  if ((budget.aiDaily ?? 0) >= (budget.aiDailyLimit ?? 0)) return true;
  if (
    (budget.aiNeuronsDailyLimit ?? 0) > 0 &&
    (budget.aiNeuronsDaily ?? 0) + MIN_AI_RESERVATION_NEURONS >
      (budget.aiNeuronsDailyLimit ?? 0)
  ) {
    return true;
  }
  return false;
};

export const isAiLoopAllowed = (
  state: Pick<
    AiControlState,
    "authMode" | "serverAiConfigured" | "isPaused" | "isIdlePaused" | "budget"
  >,
): boolean => {
  if (state.isPaused || state.isIdlePaused) return false;
  if (
    state.authMode === "owner" ||
    state.authMode === "open" ||
    state.authMode === "free-tier"
  ) {
    return state.serverAiConfigured && !isServerBudgetExhausted(state.budget);
  }
  return false;
};

export type TtsCapReason =
  "daily-neurons" | "daily-clips" | "hourly-clips" | null;

// Precedence favors daily caps (which last until 00:00 UTC) over the rolling
// hourly clip window so HUD tooltips always reflect the binding reset clock.
export const getTtsCapReason = (
  budget: AiBudgetTelemetry | null,
): TtsCapReason => {
  if (!budget) return null;
  const neuronLimit = budget.aiNeuronsDailyLimit ?? 0;
  if (neuronLimit > 0) {
    const ttsCeiling = Math.max(0, neuronLimit - TTS_AI_NEURON_RESERVE);
    if (
      (budget.aiNeuronsDaily ?? 0) + MIN_TTS_RESERVATION_NEURONS >
      ttsCeiling
    ) {
      return "daily-neurons";
    }
  }
  if (
    (budget.ttsDailyLimit ?? 0) > 0 &&
    (budget.ttsDaily ?? 0) >= (budget.ttsDailyLimit ?? 0)
  ) {
    return "daily-clips";
  }
  if (
    (budget.ttsHourlyLimit ?? 0) > 0 &&
    (budget.ttsHourly ?? 0) >= (budget.ttsHourlyLimit ?? 0)
  ) {
    return "hourly-clips";
  }
  return null;
};

export const isTtsBudgetExhausted = (
  budget: AiBudgetTelemetry | null,
): boolean => getTtsCapReason(budget) !== null;

export const getTtsCapTooltip = (
  budget: AiBudgetTelemetry | null,
): string | undefined => {
  const reason = getTtsCapReason(budget);
  if (!reason || !budget) return undefined;
  if (reason === "daily-neurons") {
    return `Daily voice slice reached — live captions stay active until 00:00 UTC (${TTS_AI_NEURON_RESERVE.toLocaleString()} Neurons reserved for Gemma 4)`;
  }
  if (reason === "daily-clips") {
    return `Daily voice clip cap reached (${budget.ttsDaily}/${budget.ttsDailyLimit}) — live captions stay active until 00:00 UTC`;
  }
  return `Hourly voice clip cap reached (${budget.ttsHourly}/${budget.ttsHourlyLimit}) — resumes automatically as the rolling hour clears`;
};

export type VoiceControlMode = "on" | "capped" | "muted";

export interface VoiceControlState {
  mode: VoiceControlMode;
  label: "Voice On" | "Voice Cap" | "Muted";
  ariaLabel: "Mute agent voices" | "Unmute agent voices";
  ariaPressed: boolean;
  isCapped: boolean;
  capReason: TtsCapReason;
  tooltip: string | undefined;
}

// Single source of truth shared by WorldStatusBar and ChatWindow so both voice
// toggle buttons always stay aligned on mode, label, ARIA state, and tooltip.
export const getVoiceControlState = (state: {
  isSpeechMuted: boolean;
  serverTtsConfigured: boolean;
  budget: AiBudgetTelemetry | null;
}): VoiceControlState => {
  const capReason = state.serverTtsConfigured
    ? getTtsCapReason(state.budget)
    : null;
  const isCapped = capReason !== null;
  const capTooltip = isCapped ? getTtsCapTooltip(state.budget) : undefined;

  if (state.isSpeechMuted) {
    return {
      mode: "muted",
      label: "Muted",
      ariaLabel: "Unmute agent voices",
      ariaPressed: false,
      isCapped,
      capReason,
      tooltip: capTooltip
        ? `Agent voices muted — ${capTooltip}`
        : "Agent voices muted — click to unmute",
    };
  }

  if (isCapped) {
    return {
      mode: "capped",
      label: "Voice Cap",
      ariaLabel: "Mute agent voices",
      ariaPressed: true,
      isCapped: true,
      capReason,
      tooltip: capTooltip,
    };
  }

  return {
    mode: "on",
    label: "Voice On",
    ariaLabel: "Mute agent voices",
    ariaPressed: true,
    isCapped: false,
    capReason: null,
    tooltip: undefined,
  };
};

// Shared Workers AI Deepgram Aura-1 speech is enabled by default whenever the
// server TTS binding is configured and within the shared DO voice ceiling.
export const canUseServerTts = (
  state: Pick<AiControlState, "authMode" | "serverTtsConfigured"> & {
    budget?: AiBudgetTelemetry | null;
  },
): boolean =>
  state.serverTtsConfigured &&
  state.authMode !== "denied" &&
  !isTtsBudgetExhausted(state.budget ?? null);

// Even after the daily/hourly synthesis cap is reached, already-synthesized
// clips cached in Cloudflare Edge Cache or DO SQLite can still play at 0 Neurons.
export const canFetchCachedServerTts = (
  state: Pick<AiControlState, "authMode" | "serverTtsConfigured">,
): boolean => state.serverTtsConfigured && state.authMode !== "denied";

export const useAiControlStore = create<AiControlState & AiControlActions>()(
  (set, get) => ({
    authMode: "denied",
    requiresAuth: true,
    publicFreeTier: false,
    serverAiConfigured: false,
    serverTtsConfigured: false,
    activeProvider: "none",
    activeModel: "",
    ttsModel: "",
    statusLoaded: false,
    budget: null,
    isPaused: false,
    isIdlePaused: false,
    lastActivityAt: Date.now(),

    recordActivity: (now = Date.now()) => {
      const state = get();
      if (state.isIdlePaused || now - state.lastActivityAt > 1000) {
        set({ lastActivityAt: now, isIdlePaused: false });
      }
    },

    checkIdle: (now = Date.now()) => {
      const state = get();
      if (!state.isIdlePaused && now - state.lastActivityAt >= IDLE_PAUSE_MS) {
        set({ isIdlePaused: true });
      }
    },

    togglePaused: () =>
      set((state) => ({
        isPaused: !state.isPaused,
        isIdlePaused: false,
        lastActivityAt: Date.now(),
      })),

    applyStatus: (status) =>
      set({
        authMode: status.authMode,
        requiresAuth: status.requiresAuth,
        publicFreeTier: Boolean(status.publicFreeTier),
        serverAiConfigured: status.serverAiConfigured,
        serverTtsConfigured: status.serverTtsConfigured,
        activeProvider: status.activeProvider ?? "none",
        activeModel: status.activeModel ?? "",
        ttsModel: status.ttsModel ?? "",
        budget: status.budget,
        statusLoaded: true,
      }),
  }),
);

exposeStoreForDebug("__aiControlStore", useAiControlStore);
