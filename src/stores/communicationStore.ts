import { create } from "zustand";
import { immer } from "zustand/middleware/immer";

import type { Message } from "@/domain/message";
import { exposeStoreForDebug } from "@/lib/exposeStore";

export interface ActiveSpeech {
  messageId: string;
  speakerId: string;
  speakerName: string;
  text: string;
  audible: boolean;
}

// Chat state: the shared message log plus UI flags. isChatInputFocused gates the
// camera's WASD handling in Scene so typing doesn't move the player.
interface CommunicationStore {
  messages: Message[];
  // Local receipt timestamps for live (non-replay) messages so auto-speech
  // never suffers from client-vs-server clock skew.
  liveReceivedAt: Record<string, number>;
  activeSpeech: ActiveSpeech | null;
  isChatVisible: boolean;
  isChatInputFocused: boolean;
  isSpeechMuted: boolean;
  unreadCount: number;
  addMessage: (message: Message, options?: { isReplay?: boolean }) => void;
  setActiveSpeech: (speech: ActiveSpeech | null) => void;
  clearActiveSpeech: (messageId?: string) => void;
  toggleChatVisibility: () => void;
  setChatVisible: (visible: boolean) => void;
  setChatInputFocused: (isFocused: boolean) => void;
  toggleSpeechMuted: () => void;
}

export const useCommunicationStore = create<CommunicationStore>()(
  immer((set) => ({
    messages: [],
    liveReceivedAt: {},
    activeSpeech: null,
    isChatVisible: false,
    isChatInputFocused: false,
    isSpeechMuted: false,
    unreadCount: 0,

    addMessage: (message, options) =>
      set((state) => {
        // Deduplicate by message id so reconnect replays never duplicate lines.
        if (state.messages.some((existing) => existing.id === message.id)) {
          return;
        }
        state.messages.push(message);
        if (!options?.isReplay) {
          state.liveReceivedAt[message.id] = Date.now();
          if (!state.isChatVisible) {
            state.unreadCount += 1;
          }
        }
      }),
    setActiveSpeech: (speech) =>
      set((state) => {
        state.activeSpeech = speech;
      }),
    clearActiveSpeech: (messageId) =>
      set((state) => {
        if (
          !messageId ||
          (state.activeSpeech && state.activeSpeech.messageId === messageId)
        ) {
          state.activeSpeech = null;
        }
      }),
    toggleChatVisibility: () =>
      set((state) => {
        state.isChatVisible = !state.isChatVisible;
        if (state.isChatVisible) {
          state.unreadCount = 0;
        }
      }),
    setChatVisible: (visible) =>
      set((state) => {
        state.isChatVisible = visible;
        if (visible) {
          state.unreadCount = 0;
        }
      }),
    setChatInputFocused: (isFocused) =>
      set((state) => {
        state.isChatInputFocused = isFocused;
      }),
    toggleSpeechMuted: () =>
      set((state) => {
        state.isSpeechMuted = !state.isSpeechMuted;
      }),
  })),
);

exposeStoreForDebug("__communicationStore", useCommunicationStore);
