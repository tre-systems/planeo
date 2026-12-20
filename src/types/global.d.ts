import type { useAgentMemoryStore } from "@/stores/agentMemoryStore";
import type { useAiControlStore } from "@/stores/aiControlStore";
import type { useBoxStore } from "@/stores/boxStore";
import type { useCommunicationStore } from "@/stores/communicationStore";
import type { useEventStore } from "@/stores/eventStore";
import type { useEyesStore } from "@/stores/eyesStore";
import type { useRawEyeEventStore } from "@/stores/rawEyeEventStore";

// Debug handles attached by exposeStoreForDebug() outside production.
declare global {
  interface Window {
    __agentMemoryStore?: typeof useAgentMemoryStore;
    __aiControlStore?: typeof useAiControlStore;
    __boxStore?: typeof useBoxStore;
    __communicationStore?: typeof useCommunicationStore;
    __eventStore?: typeof useEventStore;
    __eyesStore?: typeof useEyesStore;
    __rawEyeEventStore?: typeof useRawEyeEventStore;
  }
}

// Allows dot access under noPropertyAccessFromIndexSignature for the one env
// var that MUST be read as `process.env.NODE_ENV` (Vite's static define).
declare global {
  namespace NodeJS {
    interface ProcessEnv {
      NODE_ENV?: "development" | "production" | "test";
    }
  }
}
