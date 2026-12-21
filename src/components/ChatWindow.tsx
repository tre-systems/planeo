import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import { WIRE_FORMAT_VERSION } from "@/domain/common";
import { type ChatMessageEventType } from "@/domain/event";
import { audioQueue } from "@/lib/audioQueue";
import {
  getVoiceControlState,
  isServerBudgetExhausted,
  useAiControlStore,
} from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEventStore } from "@/stores/eventStore";

import { ChatInput } from "./ChatInput";
import { ChatMessage } from "./ChatMessage";

const ttsEnabled = import.meta.env["VITE_TTS_ENABLED"] !== "false";

interface ChatWindowProps {
  myId: string;
  myName?: string;
  isStarted: boolean;
  startedAt: number | null;
}

export const ChatWindow = ({
  myId,
  myName,
  isStarted,
  startedAt,
}: ChatWindowProps) => {
  const { messages, isSpeechMuted, toggleSpeechMuted, setChatVisible } =
    useCommunicationStore(
      useShallow((s) => ({
        messages: s.messages,
        isSpeechMuted: s.isSpeechMuted,
        toggleSpeechMuted: s.toggleSpeechMuted,
        setChatVisible: s.setChatVisible,
      })),
    );
  const addMessage = useCommunicationStore((s) => s.addMessage);
  const sendChatMessage = useEventStore((s) => s.sendChatMessage);
  const isConnected = useEventStore((s) => s.isConnected);
  const { authMode, serverAiConfigured, serverTtsConfigured, budget } =
    useAiControlStore(
      useShallow((s) => ({
        authMode: s.authMode,
        serverAiConfigured: s.serverAiConfigured,
        serverTtsConfigured: s.serverTtsConfigured,
        budget: s.budget,
      })),
    );
  const budgetExhausted = isServerBudgetExhausted(budget);
  const aiSleeping =
    budgetExhausted || authMode === "denied" || !serverAiConfigured;
  const voice = getVoiceControlState({
    isSpeechMuted,
    serverTtsConfigured,
    budget,
  });
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSendMessage = (text: string) => {
    const newMessage: ChatMessageEventType = {
      v: WIRE_FORMAT_VERSION,
      id: crypto.randomUUID(),
      userId: myId,
      name: myName || myId,
      text,
      timestamp: Date.now(),
      type: "chatMessage",
    };

    addMessage(newMessage);
    void sendChatMessage(newMessage);
  };

  return (
    <section
      className="chat-panel"
      aria-label="Shared chat"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setChatVisible(false);
        }
      }}
    >
      <header className="chat-header">
        <div className="chat-title-group">
          <span
            className={`status-dot${isConnected ? " status-dot--live" : ""}`}
            aria-hidden="true"
          />
          <h2 className="chat-title">Shared Chat</h2>
        </div>
        <div className="chat-header-actions">
          {ttsEnabled && (
            <button
              type="button"
              className={`icon-btn${
                voice.mode === "on"
                  ? " icon-btn--active"
                  : voice.mode === "capped"
                    ? " icon-btn--capped"
                    : " icon-btn--muted"
              }`}
              aria-pressed={voice.ariaPressed}
              aria-label={voice.ariaLabel}
              aria-description={voice.tooltip}
              title={voice.tooltip}
              onClick={() => {
                if (!isSpeechMuted) audioQueue.stopAll();
                toggleSpeechMuted();
              }}
            >
              <span
                className={`status-dot${
                  voice.mode === "on"
                    ? " status-dot--live"
                    : voice.mode === "muted"
                      ? " status-dot--muted"
                      : ""
                }`}
                aria-hidden="true"
              />
              <span>{voice.label}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label="Close chat"
            onClick={() => setChatVisible(false)}
          >
            ✕
          </button>
        </div>
      </header>
      <div
        className="chat-messages"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Conversation history"
      >
        {messages.length === 0 ? (
          <div className="chat-empty">
            {aiSleeping ? (
              <p>
                {budgetExhausted
                  ? "Today's free Workers AI Neuron cap has been reached — it resets automatically at 00:00 UTC. You can still explore and chat with other visitors!"
                  : "Orion, Nova, and Vega are offline in this local preview. You can still explore the gallery and chat with other visitors."}
              </p>
            ) : (
              <p>
                Say hello to Orion, Nova, or Vega, mention a name to talk
                directly, or ask everyone what they see.
              </p>
            )}
          </div>
        ) : (
          messages.map((msg) => (
            <ChatMessage
              key={msg.id}
              message={msg}
              currentUserId={myId}
              isStarted={isStarted}
              startedAt={startedAt}
            />
          ))
        )}
        <div ref={messagesEndRef} />
      </div>
      <ChatInput onSendMessage={handleSendMessage} />
    </section>
  );
};
