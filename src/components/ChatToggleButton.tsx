import { useShallow } from "zustand/react/shallow";

import { useCommunicationStore } from "@/stores/communicationStore";

export const ChatToggleButton = () => {
  const { isChatVisible, unreadCount, toggleChatVisibility } =
    useCommunicationStore(
      useShallow((s) => ({
        isChatVisible: s.isChatVisible,
        unreadCount: s.unreadCount,
        toggleChatVisibility: s.toggleChatVisibility,
      })),
    );

  // When open, the chat drawer header provides the Close control so the FAB
  // never overlaps the Send button on desktop or mobile.
  if (isChatVisible) return null;

  return (
    <button
      type="button"
      className="chat-fab"
      onClick={toggleChatVisibility}
      aria-expanded={isChatVisible}
      aria-label={
        unreadCount > 0 ? `Open chat (${unreadCount} unread)` : "Open chat"
      }
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      <span>Chat</span>
      {unreadCount > 0 && (
        <span className="chat-fab-badge" aria-hidden="true">
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      )}
    </button>
  );
};
