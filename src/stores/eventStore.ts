import { create } from "zustand";
import { immer } from "zustand/middleware/immer";

import { getAIAgents, setAIAgents } from "@/domain/aiAgent";
import {
  BoxUpdatePayloadSchema,
  type ValidatedBoxUpdatePayloadType,
} from "@/domain/box";
import { WIRE_FORMAT_VERSION } from "@/domain/common";
import type { AIAgent } from "@/domain/config";
import {
  EventSchema,
  ChatMessageEventType,
  ChatMessageEventSchema,
} from "@/domain/event";
import { postWorldEventChecked } from "@/lib/eventEgress";
import { exposeStoreForDebug } from "@/lib/exposeStore";
import { log } from "@/lib/log";
import { throttle } from "@/lib/utils";

import { useBoxStore } from "./boxStore";
import { useCommunicationStore } from "./communicationStore";
import { useRawEyeEventStore } from "./rawEyeEventStore";

// Delay before rebuilding a CLOSED EventSource (one that gave up retrying).
const RECONNECT_DELAY_MS = 3000;
// EventHub emits a named `ping` event every 10 s; >25 s of silence means the
// SSE pipe went silently half-open (e.g. HTTP/3 or proxy drop without FIN).
const SSE_SILENCE_TIMEOUT_MS = 25_000;
const VISIBILITY_STALE_TIMEOUT_MS = 15_000;
const LIVENESS_CHECK_INTERVAL_MS = 5_000;
const FORCE_RECONNECT_MIN_GAP_MS = 5_000;

// The id and per-stream secret used for the current connection: reconnects
// reuse clientId and mint a fresh streamToken so leave beacons can only close
// the caller's own stream.
let lastClientId: string | undefined;
let activeStreamToken: string | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let livenessTimer: ReturnType<typeof setInterval> | null = null;
let lastServerEventAt = 0;
let lastForcedReconnectAt = 0;

const sendLeaveBeacon = (clientId: string, streamToken: string): void => {
  const url = `/api/events?leave=1&id=${encodeURIComponent(clientId)}&sid=${encodeURIComponent(streamToken)}`;
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function" &&
    navigator.sendBeacon(url)
  ) {
    return;
  }
  void fetch(url, { method: "POST", keepalive: true }).catch(() => {});
};

interface EventStoreState {
  isConnected: boolean;
  connectedAt: number;
  connectionSeq: number;
  hasReceivedInitialHost: boolean;
  hostId: string | null;
  agents: AIAgent[];
  eventSourceInstance: EventSource | null;
}

interface EventStoreActions {
  connect: (myId: string) => void;
  disconnect: () => void;
  forceReconnect: (reason: string) => void;
  checkStreamHealth: () => void;
  sendBoxUpdate: (boxUpdate: ValidatedBoxUpdatePayloadType) => void;
  sendChatMessage: (message: ChatMessageEventType) => Promise<void>;
  _handleMessage: (event: MessageEvent) => void;
  _handleError: (event: Event) => void;
}

export const useEventStore = create<EventStoreState & EventStoreActions>()(
  immer((set, get) => {
    const sendBoxUpdateNow = async (
      boxUpdate: ValidatedBoxUpdatePayloadType,
    ): Promise<void> => {
      if (!get().isConnected) {
        log.warn("sse", "Box update skipped: not connected");
        return;
      }

      const parsedPayload = BoxUpdatePayloadSchema.safeParse(boxUpdate);
      if (!parsedPayload.success) {
        log.error("sse", "Invalid box update payload before sending", {
          details: parsedPayload.error.flatten(),
        });
        return;
      }

      await postWorldEventChecked(parsedPayload.data, { kind: "box update" });
    };

    // One throttle per box id. A single shared throttle would let box B's
    // update cancel box A's pending trailing send, leaving A's final rest
    // pose permanently untransmitted (viewers see it hovering mid-motion).
    const throttledBoxSenders = new Map<
      string,
      (u: ValidatedBoxUpdatePayloadType) => Promise<void | undefined>
    >();
    const throttledSendForBox = (id: string) => {
      let sender = throttledBoxSenders.get(id);
      if (!sender) {
        sender = throttle(sendBoxUpdateNow, 300);
        throttledBoxSenders.set(id, sender);
      }
      return sender;
    };

    return {
      isConnected: false,
      connectedAt: Date.now(),
      connectionSeq: 0,
      hasReceivedInitialHost: false,
      hostId: null,
      agents: getAIAgents(),
      eventSourceInstance: null,

      connect: (myId: string) => {
        if (get().eventSourceInstance || get().isConnected) return;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (livenessTimer) {
          clearInterval(livenessTimer);
          livenessTimer = null;
        }
        lastClientId = myId;
        const streamToken = crypto.randomUUID();
        activeStreamToken = streamToken;
        lastServerEventAt = Date.now();
        const es = new EventSource(
          `/api/events?id=${encodeURIComponent(myId)}&sid=${encodeURIComponent(streamToken)}`,
        );
        set({
          eventSourceInstance: es,
          isConnected: false,
          connectedAt: Date.now(),
          hasReceivedInitialHost: false,
        });

        es.onopen = () => {
          lastServerEventAt = Date.now();
          set((state) => {
            state.isConnected = true;
            state.connectedAt = Date.now();
            state.connectionSeq += 1;
            state.hasReceivedInitialHost = false;
          });
        };
        es.addEventListener("ping", () => {
          lastServerEventAt = Date.now();
        });
        es.onmessage = (event: MessageEvent) => get()._handleMessage(event);
        es.onerror = (event: Event) => get()._handleError(event);

        livenessTimer = setInterval(() => {
          if (
            get().isConnected &&
            Date.now() - lastServerEventAt > SSE_SILENCE_TIMEOUT_MS
          ) {
            get().forceReconnect("SSE stream silent past watchdog timeout");
          }
        }, LIVENESS_CHECK_INTERVAL_MS);
      },

      forceReconnect: (reason: string) => {
        if (!lastClientId) return;
        const now = Date.now();
        if (now - lastForcedReconnectAt < FORCE_RECONNECT_MIN_GAP_MS) return;
        lastForcedReconnectAt = now;
        log.warn("sse", "Forcing SSE reconnect", { reason });

        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (livenessTimer) {
          clearInterval(livenessTimer);
          livenessTimer = null;
        }
        const es = get().eventSourceInstance;
        if (es) {
          es.onopen = null;
          es.onmessage = null;
          es.onerror = null;
          es.close();
        }
        activeStreamToken = undefined;
        set({
          eventSourceInstance: null,
          isConnected: false,
          hostId: null,
          hasReceivedInitialHost: false,
        });
        get().connect(lastClientId);
      },

      checkStreamHealth: () => {
        if (
          get().isConnected &&
          Date.now() - lastServerEventAt > VISIBILITY_STALE_TIMEOUT_MS
        ) {
          get().forceReconnect("SSE stream stale after returning to tab");
        }
      },

      disconnect: () => {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (livenessTimer) {
          clearInterval(livenessTimer);
          livenessTimer = null;
        }
        const es = get().eventSourceInstance;
        if (es) {
          const idToLeave = lastClientId;
          const tokenToLeave = activeStreamToken;
          activeStreamToken = undefined;
          es.close();
          if (idToLeave && tokenToLeave) {
            sendLeaveBeacon(idToLeave, tokenToLeave);
          }
          set({
            eventSourceInstance: null,
            isConnected: false,
            // A client that is no longer listening must not keep acting as
            // host (driving agents and box physics) off a stale election.
            hostId: null,
          });
        }
      },

      // Fire-and-forget: the optimistic update is synchronous and the send is
      // throttled — there is nothing meaningful for a caller to await.
      sendBoxUpdate: (boxUpdate: ValidatedBoxUpdatePayloadType) => {
        useBoxStore.getState().optimisticallySetBoxState(boxUpdate);
        throttledSendForBox(boxUpdate.id)(boxUpdate);
      },

      sendChatMessage: async (message: ChatMessageEventType) => {
        if (!get().isConnected) {
          log.warn("sse", "Chat message skipped: not connected");
          return;
        }

        const parsedPayload = ChatMessageEventSchema.safeParse(message);
        if (!parsedPayload.success) {
          log.error("sse", "Invalid chat message payload before sending", {
            details: parsedPayload.error.flatten(),
          });
          return;
        }

        await postWorldEventChecked(parsedPayload.data, {
          kind: "chat message",
        });
      },

      // Direct fan-out: each event type goes straight to the store that owns
      // it. `data` is already narrowed by the discriminated union — no casts.
      _handleMessage: (event: MessageEvent) => {
        lastServerEventAt = Date.now();
        try {
          const raw: unknown = JSON.parse(event.data);
          if (
            typeof raw === "object" &&
            raw !== null &&
            "v" in raw &&
            typeof (raw as { v?: unknown }).v === "number" &&
            (raw as { v: number }).v !== WIRE_FORMAT_VERSION
          ) {
            log.warn("sse", "Wire format version mismatch — reload to update", {
              expected: WIRE_FORMAT_VERSION,
              received: (raw as { v: number }).v,
            });
            return;
          }

          const parsedEvent = EventSchema.safeParse(raw);
          if (!parsedEvent.success) {
            log.error("sse", "Failed to parse event", {
              details: parsedEvent.error.flatten(),
            });
            return;
          }

          const data = parsedEvent.data;
          if (data.type === "eyeUpdate") {
            useRawEyeEventStore.getState().setEye(data);
          } else if (data.type === "eyeLeave") {
            useRawEyeEventStore.getState().removeEye(data.id);
          } else if (data.type === "chatMessage") {
            // EventHub always flushes historical `recentChat` BEFORE the first
            // `host` event on a connection, so `!hasReceivedInitialHost` marks
            // replays deterministically without depending on client/server
            // clock alignment.
            const isReplay = !get().hasReceivedInitialHost;
            if (data.userId !== lastClientId || isReplay) {
              useCommunicationStore.getState().addMessage(data, { isReplay });
            }
          } else if (data.type === "box") {
            useBoxStore.getState().handleBoxEvent(data);
          } else if (data.type === "host") {
            // Hydrate box pose + velocity snapshots BEFORE promoting hostId so
            // newly mounted dynamic RigidBodies start with the handoff state.
            if (data.boxes) {
              useBoxStore.getState().applyHandoffSnapshots(data.boxes);
            }
            if (data.agents && data.agents.length > 0) {
              setAIAgents(data.agents);
              set({
                hostId: data.hostId,
                agents: data.agents,
                hasReceivedInitialHost: true,
              });
            } else {
              set({ hostId: data.hostId, hasReceivedInitialHost: true });
            }
          }
        } catch (error) {
          log.error("sse", "Error processing SSE message", {
            error: String(error),
          });
        }
      },

      _handleError: () => {
        log.error("sse", "EventSource connection error");
        // Keep the instance: EventSource reconnects by itself and onopen will
        // flip isConnected back. Only a CLOSED source is done for good — drop
        // it and retry with a fresh one. hostId is cleared either way so a
        // disconnected ex-host stops driving agents (and double-billing
        // Gemini) off a stale election; the stream replays the current host
        // on (re)connect.
        const es = get().eventSourceInstance;
        const closed = es?.readyState === EventSource.CLOSED;
        set((state) => {
          state.isConnected = false;
          state.hostId = null;
          if (closed) state.eventSourceInstance = null;
        });
        if (closed && lastClientId) {
          const myId = lastClientId;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            get().connect(myId);
          }, RECONNECT_DELAY_MS);
        }
      },
    };
  }),
);

exposeStoreForDebug("__eventStore", useEventStore);
