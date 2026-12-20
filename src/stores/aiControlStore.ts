// Runtime AI access, BYOK key, budget telemetry, and idle-pause state.
// Credentials live in sessionStorage only (never baked into client bundles and
// never persisted across browser sessions).
import { create } from "zustand";

import { exposeStoreForDebug } from "@/lib/exposeStore";
import { worldWriteToken } from "@/lib/worldAuth";

export type ClientAiAuthMode =
  "owner" | "byok" | "free-tier" | "open" | "denied";

export type ActiveAiProvider = "workers-ai" | "gemini" | "byok-gemini" | "none";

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

const OWNER_TOKEN_KEY = "planeo.ownerToken";
const BYOK_KEY_STORAGE = "planeo.byokApiKey";

const readSession = (key: string): string => {
  try {
    if (typeof sessionStorage === "undefined") return "";
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
};

const writeSession = (key: string, value: string): void => {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // Ignore restricted storage environments.
  }
};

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
  ownerToken: string;
  byokApiKey: string;
  isPaused: boolean;
  isIdlePaused: boolean;
  lastActivityAt: number;
  isModalOpen: boolean;
}

interface AiControlActions {
  recordActivity: (now?: number) => void;
  checkIdle: (now?: number) => void;
  togglePaused: () => void;
  setModalOpen: (open: boolean) => void;
  setOwnerToken: (token: string) => void;
  setByokApiKey: (apiKey: string) => void;
  clearCredentials: () => void;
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

export const isServerBudgetExhausted = (
  budget: AiBudgetTelemetry | null,
): boolean => {
  if (!budget) return false;
  if ((budget.aiHourly ?? 0) >= (budget.aiHourlyLimit ?? 0)) return true;
  if ((budget.aiDaily ?? 0) >= (budget.aiDailyLimit ?? 0)) return true;
  if (
    (budget.aiNeuronsDailyLimit ?? 0) > 0 &&
    (budget.aiNeuronsDaily ?? 0) >= (budget.aiNeuronsDailyLimit ?? 0)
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
  if (state.authMode === "byok") return true;
  if (
    state.authMode === "owner" ||
    state.authMode === "open" ||
    state.authMode === "free-tier"
  ) {
    return state.serverAiConfigured && !isServerBudgetExhausted(state.budget);
  }
  return false;
};

export const isTtsBudgetExhausted = (
  budget: AiBudgetTelemetry | null,
): boolean => {
  if (!budget) return false;
  if (
    (budget.ttsHourlyLimit ?? 0) > 0 &&
    (budget.ttsHourly ?? 0) >= (budget.ttsHourlyLimit ?? 0)
  ) {
    return true;
  }
  if (
    (budget.ttsDailyLimit ?? 0) > 0 &&
    (budget.ttsDaily ?? 0) >= (budget.ttsDailyLimit ?? 0)
  ) {
    return true;
  }
  if (
    (budget.aiNeuronsDailyLimit ?? 0) > 0 &&
    (budget.aiNeuronsDaily ?? 0) >= (budget.aiNeuronsDailyLimit ?? 0)
  ) {
    return true;
  }
  return false;
};

// Shared Workers AI Deepgram Aura-1 speech is available by default to all
// authorized sessions (including public free-tier and BYOK) when configured
// and within the shared Durable Object Neuron & TTS caps.
export const canUseServerTts = (
  state: Pick<AiControlState, "authMode" | "serverTtsConfigured"> & {
    budget?: AiBudgetTelemetry | null;
  },
): boolean =>
  state.serverTtsConfigured &&
  state.authMode !== "denied" &&
  !isTtsBudgetExhausted(state.budget ?? null);

export const getEffectiveBearerToken = (
  state: Pick<AiControlState, "ownerToken">,
): string | undefined => state.ownerToken || worldWriteToken();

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
    ownerToken: readSession(OWNER_TOKEN_KEY),
    byokApiKey: readSession(BYOK_KEY_STORAGE),
    isPaused: false,
    isIdlePaused: false,
    lastActivityAt: Date.now(),
    isModalOpen: false,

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

    setModalOpen: (open) => set({ isModalOpen: open }),

    setOwnerToken: (token) => {
      const trimmed = token.trim();
      writeSession(OWNER_TOKEN_KEY, trimmed);
      set({
        ownerToken: trimmed,
        isIdlePaused: false,
        lastActivityAt: Date.now(),
      });
    },

    setByokApiKey: (apiKey) => {
      const trimmed = apiKey.trim();
      writeSession(BYOK_KEY_STORAGE, trimmed);
      set({
        byokApiKey: trimmed,
        authMode: trimmed ? "byok" : get().authMode,
        isIdlePaused: false,
        lastActivityAt: Date.now(),
      });
    },

    clearCredentials: () => {
      writeSession(OWNER_TOKEN_KEY, "");
      writeSession(BYOK_KEY_STORAGE, "");
      set({ ownerToken: "", byokApiKey: "", authMode: "denied" });
    },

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
