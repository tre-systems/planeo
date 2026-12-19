import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import { WIRE_FORMAT_VERSION } from "@/domain/common";
import { type ChatMessageEventType } from "@/domain/event";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEventStore } from "@/stores/eventStore";

import { ChatInput } from "./ChatInput";
import { ChatMessage } from "./ChatMessage";

const ttsEnabled = import.meta.env["VITE_TTS_ENABLED"] !== "false";

interface ChatWindowProps {
  myId: string;
}

export const ChatWindow = ({ myId }: ChatWindowProps) => {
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
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSendMessage = (text: string) => {
    const newMessage: ChatMessageEventType = {
      v: WIRE_FORMAT_VERSION,
      id: crypto.randomUUID(),
      userId: myId,
      name: "You",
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
              onClick={toggleSpeechMuted}
            >
              {isSpeechMuted ? "Muted" : "Voice"}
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
          <p className="chat-empty">
            Say hello to Orion or Nova, mention either name to talk directly, or
            ask them both what they see.
          </p>
        ) : (
          messages.map((msg) => (
            <ChatMessage key={msg.id} message={msg} currentUserId={myId} />
          ))
        )}
        <div ref={messagesEndRef} />
      </div>
      <ChatInput onSendMessage={handleSendMessage} />
    </section>
  );
};
