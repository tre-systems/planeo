import React, { useId, useState } from "react";

import { useCommunicationStore } from "@/stores/communicationStore";

interface ChatInputProps {
  onSendMessage: (message: string) => void;
}

export const ChatInput = ({ onSendMessage }: ChatInputProps) => {
  const inputId = useId();
  const [message, setMessage] = useState("");
  const setChatInputFocused = useCommunicationStore(
    (s) => s.setChatInputFocused,
  );

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = message.trim();
    if (!trimmed) return;
    onSendMessage(trimmed);
    setMessage("");
  };

  return (
    <form className="chat-form" onSubmit={handleSubmit}>
      <label htmlFor={inputId} className="visually-hidden">
        Message agents and visitors
      </label>
      <input
        id={inputId}
        className="chat-input"
        type="text"
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        // The focus flag gates the camera's WASD handling in Scene.
        onFocus={() => setChatInputFocused(true)}
        onBlur={() => setChatInputFocused(false)}
        placeholder="Say hi to Orion or Nova…"
        maxLength={1000}
      />
      <button
        type="submit"
        className="chat-send-btn"
        disabled={!message.trim()}
      >
        Send
      </button>
    </form>
  );
};
