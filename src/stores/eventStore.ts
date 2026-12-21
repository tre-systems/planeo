import { create } from "zustand";
import { immer } from "zustand/middleware/immer";

import type { AgentMemoryState } from "@/domain/agentMemory";
import { getAIAgents, setAIAgents } from "@/domain/aiAgent";
import {
  BoxUpdatePayloadSchema,
  type ValidatedBoxUpdatePayloadType,
} from "@/domain/box";
import { WIRE_FORMAT_VERSION } from "@/domain/common";
import type { AIAgent } from "@/domain/config";
import {
  ChatMessageEventSchema,
  EventSchema,
  ValidatedEyeUpdatePayloadSchema,
  type AgentMemoryEventType,
  type ChatMessageEventType,
  type EyeUpdateType,
  type HostStatusEventType,
} from "@/domain/event";
import { exposeStoreForDebug } from "@/lib/exposeStore";
import { log } from "@/lib/log";
import { throttle } from "@/lib/utils";
import { worldWriteToken } from "@/lib/worldAuth";

import { useAgentMemoryStore } from "./agentMemoryStore";
import { useBoxStore } from "./boxStore";
import { useCommunicationStore } from "./communicationStore";
import { useRawEyeEventStore } from "./rawEyeEventStore";

// Client ping interval: answered at Cloudflare's edge via EventHub's
// setWebSocketAutoResponse("ping", "pong") without waking the hibernated DO.
const PING_INTERVAL_MS = 20_000;
const PONG_TIMEOUT_MS = 10_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 10_000;
const FORCE_RECONNECT_MIN_GAP_MS = 3_000;

let lastClientId: string | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let pongTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let intentionalDisconnect = false;
let lastForcedReconnectAt = 0;
let lastServerActivityAt = 0;

const buildWebSocketUrl = (clientId: string): string => {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`${protocol}//${window.location.host}/api/events`);
  url.searchParams.set("id", clientId);
  const token = worldWriteToken();
  if (token) {
    url.searchParams.set("token", token);
  }
  return url.toString();
};

const clearSocketTimers = (): void => {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (pongTimer) {
    clearTimeout(pongTimer);
    pongTimer = null;
  }
};

interface EventStoreState {
  isConnected: boolean;
  connectedAt: number;
  connectionSeq: number;
  hasReceivedInitialHost: boolean;
  hostId: string | null;
  agents: AIAgent[];
  socket: WebSocket | null;
}

interface EventStoreActions {
  connect: (myId: string) => void;
  disconnect: () => void;
  forceReconnect: (reason: string) => void;
  checkStreamHealth: () => void;
  sendEyeUpdate: (eyeUpdate: EyeUpdateType) => void;
  sendBoxUpdate: (boxUpdate: ValidatedBoxUpdatePayloadType) => void;
  sendChatMessage: (message: ChatMessageEventType) => Promise<void>;
  sendHostStatus: (aiReady: boolean) => void;
  sendAgentMemory: (agentId: string, memory: AgentMemoryState) => void;
  _handleMessage: (event: MessageEvent) => void;
}

export const useEventStore = create<EventStoreState & EventStoreActions>()(
  immer((set, get) => {
    const sendRaw = (payload: unknown): boolean => {
      const ws = get().socket;
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      try {
        ws.send(JSON.stringify(payload));
        return true;
      } catch (error) {
        log.warn("ws", "Failed to send WebSocket message", {
          error: String(error),
        });
        return false;
      }
    };

    const sendBoxUpdateNow = (boxUpdate: ValidatedBoxUpdatePayloadType) => {
      if (!get().isConnected) return;
      const parsedPayload = BoxUpdatePayloadSchema.safeParse(boxUpdate);
      if (!parsedPayload.success) {
        log.error("ws", "Invalid box update payload before sending", {
          details: parsedPayload.error.flatten(),
        });
        return;
      }
      sendRaw(parsedPayload.data);
    };

    // One throttle per box id. A single shared throttle would let box B's
    // update cancel box A's pending trailing send, leaving A's final rest
    // pose permanently untransmitted (viewers see it hovering mid-motion).
    const throttledBoxSenders = new Map<
      string,
      (u: ValidatedBoxUpdatePayloadType) => void
    >();
    const throttledSendForBox = (id: string) => {
      let sender = throttledBoxSenders.get(id);
      if (!sender) {
        sender = throttle(sendBoxUpdateNow, 300);
        throttledBoxSenders.set(id, sender);
      }
      return sender;
    };

    const scheduleReconnect = () => {
      if (intentionalDisconnect || !lastClientId || reconnectTimer) return;
      const myId = lastClientId;
      const delay = Math.min(
        RECONNECT_BASE_MS * 2 ** reconnectAttempt,
        RECONNECT_MAX_MS,
      );
      reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        get().connect(myId);
      }, delay);
    };

    return {
      isConnected: false,
      connectedAt: Date.now(),
      connectionSeq: 0,
      hasReceivedInitialHost: false,
      hostId: null,
      agents: getAIAgents(),
      socket: null,

      connect: (myId: string) => {
        const existing = get().socket;
        if (
          existing &&
          (existing.readyState === WebSocket.OPEN ||
            existing.readyState === WebSocket.CONNECTING)
        ) {
          return;
        }
        clearSocketTimers();
        intentionalDisconnect = false;
        lastClientId = myId;
        lastServerActivityAt = Date.now();

        const ws = new WebSocket(buildWebSocketUrl(myId));
        set({
          socket: ws,
          isConnected: false,
          connectedAt: Date.now(),
          hasReceivedInitialHost: false,
        });

        ws.onopen = () => {
          if (get().socket !== ws) return;
          reconnectAttempt = 0;
          lastServerActivityAt = Date.now();
          set((state) => {
            state.isConnected = true;
            state.connectedAt = Date.now();
            state.connectionSeq += 1;
            state.hasReceivedInitialHost = false;
          });

          pingTimer = setInterval(() => {
            if (get().socket !== ws || ws.readyState !== WebSocket.OPEN) return;
            try {
              ws.send("ping");
            } catch {
              get().forceReconnect("WebSocket ping send failed");
              return;
            }
            if (pongTimer) clearTimeout(pongTimer);
            pongTimer = setTimeout(() => {
              pongTimer = null;
              if (get().socket === ws && get().isConnected) {
                get().forceReconnect("WebSocket pong timeout");
              }
            }, PONG_TIMEOUT_MS);
          }, PING_INTERVAL_MS);
        };

        ws.onmessage = (event: MessageEvent) => {
          if (get().socket !== ws) return;
          get()._handleMessage(event);
        };

        ws.onerror = () => {
          if (get().socket !== ws) return;
          log.warn("ws", "WebSocket error");
        };

        ws.onclose = () => {
          if (get().socket !== ws) return;
          clearSocketTimers();
          set({
            socket: null,
            isConnected: false,
            hostId: null,
            hasReceivedInitialHost: false,
          });
          scheduleReconnect();
        };
      },

      forceReconnect: (reason: string) => {
        if (!lastClientId) return;
        const now = Date.now();
        if (now - lastForcedReconnectAt < FORCE_RECONNECT_MIN_GAP_MS) return;
        lastForcedReconnectAt = now;
        log.warn("ws", "Forcing WebSocket reconnect", { reason });

        clearSocketTimers();
        const ws = get().socket;
        if (ws) {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          try {
            ws.close(1000, "reconnect");
          } catch {
            // Ignore close errors on broken sockets.
          }
        }
        set({
          socket: null,
          isConnected: false,
          hostId: null,
          hasReceivedInitialHost: false,
        });
        reconnectAttempt = 0;
        get().connect(lastClientId);
      },

      checkStreamHealth: () => {
        const ws = get().socket;
        if (!ws) {
          if (!intentionalDisconnect && lastClientId) {
            get().connect(lastClientId);
          }
          return;
        }
        if (ws.readyState !== WebSocket.OPEN) {
          if (ws.readyState !== WebSocket.CONNECTING) {
            get().forceReconnect("WebSocket closed while tab hidden");
          }
          return;
        }
        // Probe immediately on foreground return if idle > 15 s.
        if (Date.now() - lastServerActivityAt > 15_000) {
          try {
            ws.send("ping");
            if (pongTimer) clearTimeout(pongTimer);
            pongTimer = setTimeout(() => {
              pongTimer = null;
              if (get().socket === ws && get().isConnected) {
                get().forceReconnect("WebSocket stale after tab return");
              }
            }, PONG_TIMEOUT_MS);
          } catch {
            get().forceReconnect("WebSocket probe failed on tab return");
          }
        }
      },

      disconnect: () => {
        intentionalDisconnect = true;
        clearSocketTimers();
        const ws = get().socket;
        if (ws) {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          try {
            ws.close(1000, "client disconnect");
          } catch {
            // Ignore already-closed sockets.
          }
        }
        set({
          socket: null,
          isConnected: false,
          hostId: null,
          hasReceivedInitialHost: false,
        });
      },

      sendEyeUpdate: (eyeUpdate: EyeUpdateType) => {
        if (!get().isConnected) return;
        const parsed = ValidatedEyeUpdatePayloadSchema.safeParse(eyeUpdate);
        if (!parsed.success) {
          log.error("ws", "Invalid eyeUpdate payload before sending", {
            details: parsed.error.flatten(),
          });
          return;
        }
        sendRaw(parsed.data);
      },

      // Fire-and-forget: the optimistic update is synchronous and the send is
      // throttled — there is nothing meaningful for a caller to await.
      sendBoxUpdate: (boxUpdate: ValidatedBoxUpdatePayloadType) => {
        useBoxStore.getState().optimisticallySetBoxState(boxUpdate);
        throttledSendForBox(boxUpdate.id)(boxUpdate);
      },

      sendChatMessage: async (message: ChatMessageEventType) => {
        if (!get().isConnected) {
          log.warn("ws", "Chat message skipped: not connected");
          return;
        }
        const parsedPayload = ChatMessageEventSchema.safeParse(message);
        if (!parsedPayload.success) {
          log.error("ws", "Invalid chat message payload before sending", {
            details: parsedPayload.error.flatten(),
          });
          return;
        }
        sendRaw(parsedPayload.data);
      },

      sendHostStatus: (aiReady: boolean) => {
        if (!get().isConnected) return;
        const payload: HostStatusEventType = {
          v: WIRE_FORMAT_VERSION,
          type: "hostStatus",
          aiReady,
        };
        sendRaw(payload);
      },

      sendAgentMemory: (agentId: string, memory: AgentMemoryState) => {
        if (!get().isConnected) return;
        const payload: AgentMemoryEventType = {
          v: WIRE_FORMAT_VERSION,
          type: "agentMemory",
          agentId,
          memory,
        };
        sendRaw(payload);
      },

      // Direct fan-out: each event type goes straight to the store that owns
      // it. `data` is already narrowed by the discriminated union — no casts.
      _handleMessage: (event: MessageEvent) => {
        lastServerActivityAt = Date.now();
        if (pongTimer) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }
        if (event.data === "pong") return;
        if (typeof event.data !== "string") return;

        try {
          const raw: unknown = JSON.parse(event.data);
          if (
            typeof raw === "object" &&
            raw !== null &&
            "v" in raw &&
            typeof (raw as { v?: unknown }).v === "number" &&
            (raw as { v: number }).v !== WIRE_FORMAT_VERSION
          ) {
            log.warn("ws", "Wire format version mismatch — reload to update", {
              expected: WIRE_FORMAT_VERSION,
              received: (raw as { v: number }).v,
            });
            return;
          }

          const parsedEvent = EventSchema.safeParse(raw);
          if (!parsedEvent.success) {
            log.error("ws", "Failed to parse WebSocket event", {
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
          } else if (data.type === "agentMemory") {
            useAgentMemoryStore
              .getState()
              .hydrateAgentMemory(data.agentId, data.memory);
          } else if (data.type === "host") {
            // Hydrate box pose + velocity snapshots BEFORE promoting hostId so
            // newly mounted dynamic RigidBodies start with the handoff state.
            if (data.boxes) {
              useBoxStore.getState().applyHandoffSnapshots(data.boxes);
            }
            if (data.agents && data.agents.length > 0) {
              setAIAgents(data.agents);
              const prevAgents = get().agents;
              const rosterUnchanged =
                prevAgents.length === data.agents.length &&
                prevAgents.every((prev, i) => {
                  const next = data.agents![i];
                  return (
                    prev.id === next.id && prev.displayName === next.displayName
                  );
                });
              set({
                hostId: data.hostId,
                ...(rosterUnchanged ? {} : { agents: data.agents }),
                hasReceivedInitialHost: true,
              });
            } else {
              set({ hostId: data.hostId, hasReceivedInitialHost: true });
            }
          }
        } catch (error) {
          log.error("ws", "Error processing WebSocket message", {
            error: String(error),
          });
        }
      },
    };
  }),
);

exposeStoreForDebug("__eventStore", useEventStore);
