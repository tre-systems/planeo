import { useCallback, useEffect, useRef, useState } from "react";

import { isAIAgentId, senderDisplayName } from "@/domain/aiAgent";
import type { Message } from "@/domain/message";
import { fetchAgentSpeechBlob, fetchAiStatus } from "@/lib/aiClient";
import { audioQueue } from "@/lib/audioQueue";
import { log } from "@/lib/log";
import { canUseServerTts, useAiControlStore } from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";

const ttsEnabled = import.meta.env["VITE_TTS_ENABLED"] !== "false";

type SpeechStatus =
  "idle" | "synthesizing" | "playing" | "blocked" | "played" | "error";

interface ChatMessageProps {
  message: Message;
  currentUserId: string;
  isStarted: boolean;
  startedAt: number | null;
}

const formatTime = (timestamp: number): string => {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
};

// Deterministic pitch per speaker for free local Web Speech fallback.
const speakerPitch = (userId: string): number => {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  return 0.85 + (Math.abs(hash) % 35) / 100;
};

const supportsBrowserSpeech = (): boolean =>
  typeof window !== "undefined" &&
  "speechSynthesis" in window &&
  typeof SpeechSynthesisUtterance !== "undefined";

export const ChatMessage = ({
  message,
  currentUserId,
  isStarted,
  startedAt,
}: ChatMessageProps) => {
  const objectUrlRef = useRef<string | null>(null);
  const usingBrowserSpeechRef = useRef(false);
  const didAutoAttemptRef = useRef(false);
  const silentCaptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const mountedRef = useRef(true);
  const isSpeechMuted = useCommunicationStore((s) => s.isSpeechMuted);
  const liveReceivedAt = useCommunicationStore(
    (s) => s.liveReceivedAt[message.id],
  );
  const statusLoaded = useAiControlStore((s) => s.statusLoaded);
  const isMyMessage = message.userId === currentUserId;
  const isAgent = isAIAgentId(message.userId);
  const canSpeak = ttsEnabled && !isMyMessage && !message.text.startsWith("/");

  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>("idle");
  const speakerName = senderDisplayName(message);

  const showSilentCaption = useCallback(() => {
    if (silentCaptionTimerRef.current) {
      clearTimeout(silentCaptionTimerRef.current);
    }
    useCommunicationStore.getState().setActiveSpeech({
      messageId: message.id,
      speakerId: message.userId,
      speakerName,
      text: message.text,
      audible: false,
    });
    silentCaptionTimerRef.current = setTimeout(() => {
      silentCaptionTimerRef.current = null;
      useCommunicationStore.getState().clearActiveSpeech(message.id);
    }, 5_500);
  }, [message.id, message.text, message.userId, speakerName]);

  const stopAudio = useCallback(() => {
    audioQueue.stop(message.id);
    if (silentCaptionTimerRef.current) {
      clearTimeout(silentCaptionTimerRef.current);
      silentCaptionTimerRef.current = null;
    }
    if (usingBrowserSpeechRef.current && supportsBrowserSpeech()) {
      window.speechSynthesis.cancel();
      usingBrowserSpeechRef.current = false;
    }
    useCommunicationStore.getState().clearActiveSpeech(message.id);
  }, [message.id]);

  const playBrowserFallback = useCallback((): boolean => {
    if (!supportsBrowserSpeech()) return false;
    audioQueue.stopAll();
    const utterance = new SpeechSynthesisUtterance(message.text);
    utterance.pitch = speakerPitch(message.userId);
    utterance.rate = 1.0;
    usingBrowserSpeechRef.current = true;

    utterance.onstart = () => {
      if (!mountedRef.current) return;
      setSpeechStatus("playing");
      useCommunicationStore.getState().setActiveSpeech({
        messageId: message.id,
        speakerId: message.userId,
        speakerName,
        text: message.text,
        audible: true,
      });
    };
    utterance.onend = () => {
      usingBrowserSpeechRef.current = false;
      useCommunicationStore.getState().clearActiveSpeech(message.id);
      if (mountedRef.current) setSpeechStatus("played");
    };
    utterance.onerror = () => {
      usingBrowserSpeechRef.current = false;
      useCommunicationStore.getState().clearActiveSpeech(message.id);
      if (mountedRef.current) setSpeechStatus("blocked");
    };

    try {
      window.speechSynthesis.speak(utterance);
      setSpeechStatus("playing");
      return true;
    } catch {
      usingBrowserSpeechRef.current = false;
      return false;
    }
  }, [message.id, message.text, message.userId, speakerName]);

  const playQueuedSrc = useCallback(
    (src: string, immediate: boolean) => {
      const item = {
        id: message.id,
        src,
        speakerId: message.userId,
        onStart: () => {
          if (silentCaptionTimerRef.current) {
            clearTimeout(silentCaptionTimerRef.current);
            silentCaptionTimerRef.current = null;
          }
          useCommunicationStore.getState().setActiveSpeech({
            messageId: message.id,
            speakerId: message.userId,
            speakerName,
            text: message.text,
            audible: true,
          });
          if (mountedRef.current) setSpeechStatus("playing");
        },
        onEnd: () => {
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) setSpeechStatus("played");
        },
        onBlocked: () => {
          showSilentCaption();
          if (mountedRef.current) setSpeechStatus("blocked");
        },
        onError: () => {
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) setSpeechStatus("error");
        },
        onCancelled: () => {
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) {
            setSpeechStatus((prev) => (prev === "playing" ? "played" : "idle"));
          }
        },
      };
      if (immediate) {
        audioQueue.playNow(item);
      } else {
        audioQueue.enqueue(item);
      }
    },
    [message.id, message.text, message.userId, showSilentCaption, speakerName],
  );

  const synthesizeAndPlay = useCallback(
    async (isManual: boolean) => {
      if (objectUrlRef.current) {
        playQueuedSrc(objectUrlRef.current, isManual);
        return;
      }

      // Only AI agents (Orion & Nova) use shared server Workers AI Aura-1
      // audio (generated once globally in EventHub for all clients). Human
      // visitor messages stay text-only unless clicked, using browser speech.
      if (!isAgent) {
        if (isManual) {
          if (!playBrowserFallback()) setSpeechStatus("error");
        }
        return;
      }

      const serverTtsAllowed = canUseServerTts(useAiControlStore.getState());
      if (!serverTtsAllowed) {
        if (isManual) {
          if (!playBrowserFallback()) setSpeechStatus("error");
        } else {
          showSilentCaption();
          setSpeechStatus("idle");
        }
        return;
      }

      setSpeechStatus("synthesizing");
      try {
        const result = await fetchAgentSpeechBlob(message.id);
        if (!mountedRef.current) return;

        if (!result.ok) {
          log.warn("chat-tts", "Shared agent audio unavailable", {
            messageId: message.id,
            reason: result.reason,
          });
          if (result.reason === "rate-limited") {
            void fetchAiStatus();
          }
          if (isManual) {
            if (!playBrowserFallback()) setSpeechStatus("error");
          } else {
            // Stay quietly idle on automatic playback if daily free cap is
            // reached or offline locally, while still showing a live caption.
            showSilentCaption();
            setSpeechStatus("idle");
          }
          return;
        }

        // Guard against user muting while the fetch was in flight.
        if (!isManual && useCommunicationStore.getState().isSpeechMuted) {
          setSpeechStatus("idle");
          return;
        }

        const url = URL.createObjectURL(result.value.blob);
        objectUrlRef.current = url;
        playQueuedSrc(url, isManual);
      } catch (error) {
        if (mountedRef.current) {
          log.error("chat-tts", "Failed to load shared agent audio", {
            error: String(error),
          });
          if (isManual) {
            if (!playBrowserFallback()) setSpeechStatus("error");
          } else {
            showSilentCaption();
            setSpeechStatus("idle");
          }
        }
      }
    },
    [
      isAgent,
      message.id,
      playBrowserFallback,
      playQueuedSrc,
      showSilentCaption,
    ],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAudio();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, [stopAudio]);

  // Immediately silence this message if the user mutes agent voices mid-speech.
  useEffect(() => {
    if (isSpeechMuted) {
      stopAudio();
    }
  }, [isSpeechMuted, stopAudio]);

  // Auto-play live AI agent messages by default once the user has clicked Start
  // and AI status has loaded. Uses local receipt timestamps so client-vs-server
  // clock skew can never silence live agent voices; muted sessions still flash
  // a live caption + speaking halo for newly arriving agent lines.
  useEffect(() => {
    if (
      !canSpeak ||
      !isAgent ||
      !isStarted ||
      startedAt === null ||
      !statusLoaded ||
      didAutoAttemptRef.current
    ) {
      return;
    }
    didAutoAttemptRef.current = true;
    if (liveReceivedAt === undefined || liveReceivedAt < startedAt - 1500) {
      return;
    }
    if (isSpeechMuted) {
      showSilentCaption();
      return;
    }
    void synthesizeAndPlay(false);
  }, [
    canSpeak,
    isAgent,
    isSpeechMuted,
    isStarted,
    liveReceivedAt,
    showSilentCaption,
    startedAt,
    statusLoaded,
    synthesizeAndPlay,
  ]);

  const handleSpeechClick = () => {
    if (speechStatus === "playing") {
      stopAudio();
      setSpeechStatus("played");
      return;
    }
    void synthesizeAndPlay(true);
  };

  const senderClass = isMyMessage
    ? "chat-sender chat-sender--self"
    : speakerName.toLowerCase() === "nova"
      ? "chat-sender chat-sender--nova"
      : speakerName.toLowerCase() === "vega"
        ? "chat-sender chat-sender--vega"
        : isAgent
          ? "chat-sender chat-sender--agent"
          : "chat-sender";

  const speechLabel =
    speechStatus === "synthesizing"
      ? `Loading voice for ${speakerName}`
      : speechStatus === "playing"
        ? `Stop voice from ${speakerName}`
        : speechStatus === "blocked"
          ? `Play blocked voice from ${speakerName}`
          : speechStatus === "error"
            ? `Retry voice from ${speakerName}`
            : speechStatus === "played"
              ? `Replay voice from ${speakerName}`
              : `Play voice from ${speakerName}`;

  return (
    <article className={`chat-msg${isMyMessage ? " chat-msg--self" : ""}`}>
      <div className="chat-msg-header">
        <div className="chat-msg-meta">
          <span className={senderClass}>{speakerName}</span>
          <time
            className="chat-time"
            dateTime={new Date(message.timestamp).toISOString()}
          >
            {formatTime(message.timestamp)}
          </time>
        </div>
        {canSpeak && (
          <button
            type="button"
            className={`speech-btn${
              speechStatus === "playing"
                ? " speech-btn--playing"
                : speechStatus === "blocked"
                  ? " speech-btn--blocked"
                  : speechStatus === "error"
                    ? " speech-btn--error"
                    : ""
            }`}
            aria-label={speechLabel}
            disabled={speechStatus === "synthesizing"}
            onClick={handleSpeechClick}
          >
            {speechStatus === "synthesizing" && (
              <>
                <span className="speech-spinner" aria-hidden="true" />
                <span>Voice</span>
              </>
            )}
            {speechStatus === "playing" && (
              <>
                <span className="speech-bars" aria-hidden="true">
                  <span className="speech-bar" />
                  <span className="speech-bar" />
                  <span className="speech-bar" />
                </span>
                <span>Stop</span>
              </>
            )}
            {speechStatus === "blocked" && <span>▶ Play</span>}
            {speechStatus === "played" && <span>↻ Replay</span>}
            {speechStatus === "error" && <span>Voice off</span>}
            {speechStatus === "idle" && <span>▶ Voice</span>}
          </button>
        )}
      </div>
      <p className="chat-msg-text">{message.text}</p>
    </article>
  );
};
