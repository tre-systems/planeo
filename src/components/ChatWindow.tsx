import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import { WIRE_FORMAT_VERSION } from "@/domain/common";
import { type ChatMessageEventType } from "@/domain/event";
import { audioQueue } from "@/lib/audioQueue";
import {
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
  const { authMode, serverAiConfigured, budget, setModalOpen } =
    useAiControlStore(
      useShallow((s) => ({
        authMode: s.authMode,
        serverAiConfigured: s.serverAiConfigured,
        budget: s.budget,
        setModalOpen: s.setModalOpen,
      })),
    );
  const budgetExhausted =
    authMode !== "byok" && isServerBudgetExhausted(budget);
  const aiSleeping =
    budgetExhausted ||
    authMode === "denied" ||
    (authMode !== "byok" && !serverAiConfigured);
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
              className={`icon-btn${isSpeechMuted ? " icon-btn--muted" : ""}`}
              aria-pressed={isSpeechMuted}
              aria-label={
                isSpeechMuted ? "Unmute agent voices" : "Mute agent voices"
              }
              onClick={() => {
                if (!isSpeechMuted) audioQueue.stopAll();
                toggleSpeechMuted();
              }}
            >
              {isSpeechMuted ? "Muted" : "Voice On"}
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
              <>
                <p>
                  {budgetExhausted
                    ? "Today's free Workers AI Gemma 4 budget is spent to keep hosting at $0. You can still chat with visitors, or plug in your own Gemini key to wake Orion, Nova & Vega."
                    : "Orion, Nova & Vega are currently paused. You can chat with other visitors, or open AI settings to add your own Gemini key or owner passcode."}
                </p>
                <button
                  type="button"
                  className="icon-btn chat-unlock-btn"
                  onClick={() => setModalOpen(true)}
                >
                  {budgetExhausted ? "Add Gemini Key" : "AI Access Settings"}
                </button>
              </>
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
