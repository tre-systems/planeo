import { useEffect, useRef } from "react";

import { isAIAgentId } from "@/domain/aiAgent";
import { fetchAiStatus, generateAiChatMessage } from "@/lib/aiClient";
import { log } from "@/lib/log";
import { useAgentMemoryStore } from "@/stores/agentMemoryStore";
import { isAiLoopAllowed, useAiControlStore } from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEventStore } from "@/stores/eventStore";

import { pickRespondingAgentIds } from "./aiChatRouting";

// Schedules AI text-chat replies shortly after this user sends a chat message.
// Routes across all configured agents (mentions, group prompts, or round-robin)
// and passes each agent's rolling long-term memory. Skips API calls cleanly
// while AI is locked/sleeping in public sandbox mode.
export const useAiChat = (myId: string) => {
  const messages = useCommunicationStore((s) => s.messages);
  const agents = useEventStore((s) => s.agents);
  const inFlightAgentsRef = useRef<Set<string>>(new Set());
  const lastResponderIdRef = useRef<string | null>(null);
  const scheduledForMessageId = useRef<string | null>(null);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  // Timer callbacks read the latest history through this ref so staggered
  // follow-ups see messages that arrived after scheduling.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const clearScheduledTimers = () => {
    for (const id of timersRef.current) clearTimeout(id);
    timersRef.current.clear();
  };

  useEffect(() => {
    if (agents.length === 0 || messages.length === 0) return;

    const lastMessage = messages[messages.length - 1];

    // Only my own (human) messages trigger a reply.
    if (isAIAgentId(lastMessage.userId) || lastMessage.userId !== myId) {
      return;
    }

    // Human chat counts as activity and wakes idle-paused AI.
    useAiControlStore.getState().recordActivity();

    if (!isAiLoopAllowed(useAiControlStore.getState())) {
      return;
    }

    // Already scheduled for this exact message (an unrelated re-render).
    if (scheduledForMessageId.current === lastMessage.id) return;

    // A newer human message supersedes any pending reply.
    clearScheduledTimers();
    scheduledForMessageId.current = lastMessage.id;

    const responderIds = pickRespondingAgentIds(
      lastMessage.text,
      agents,
      lastResponderIdRef.current,
    );

    responderIds.forEach((agentId, index) => {
      const delayMs =
        index === 0 ? 1500 + Math.random() * 1000 : 3900 + Math.random() * 1200;

      const timer = setTimeout(async () => {
        timersRef.current.delete(timer);
        if (timersRef.current.size === 0) {
          scheduledForMessageId.current = null;
        }
        if (
          inFlightAgentsRef.current.has(agentId) ||
          !isAiLoopAllowed(useAiControlStore.getState())
        ) {
          return;
        }
        inFlightAgentsRef.current.add(agentId);
        lastResponderIdRef.current = agentId;

        const memorySummary = useAgentMemoryStore
          .getState()
          .getSelfMemory(agentId).memorySummary;

        log.debug("ai.chat", "Triggering AI response", { agentId, index });
        try {
          const result = await generateAiChatMessage(
            messagesRef.current.slice(-10),
            agentId,
            undefined,
            memorySummary,
          );
          if (!result.ok) {
            log.warn("ai.chat", "AI reply refused/failed", {
              agentId,
              reason: result.reason,
            });
            if (
              result.reason === "unauthorized" ||
              result.reason === "rate-limited"
            ) {
              void fetchAiStatus();
            }
          }
        } catch (error) {
          log.error("ai.chat", "Error getting AI response", {
            agentId,
            error: String(error),
          });
        } finally {
          inFlightAgentsRef.current.delete(agentId);
        }
      }, delayMs);

      timersRef.current.add(timer);
    });
  }, [agents, messages, myId]);

  // Cancel any pending replies only on unmount.
  useEffect(() => {
    return () => {
      clearScheduledTimers();
    };
  }, []);
};
