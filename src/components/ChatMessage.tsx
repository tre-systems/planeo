import { useCallback, useEffect, useRef, useState } from "react";

import { isAIAgentId, senderDisplayName } from "@/domain/aiAgent";
import type { Message } from "@/domain/message";
import { synthesizeSpeechAction } from "@/lib/aiClient";
import { log } from "@/lib/log";
import { canUseServerTts, useAiControlStore } from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEventStore } from "@/stores/eventStore";

const ttsEnabled = import.meta.env["VITE_TTS_ENABLED"] !== "false";

type SpeechStatus =
  "idle" | "synthesizing" | "playing" | "blocked" | "played" | "error";

interface ChatMessageProps {
  message: Message;
  currentUserId: string;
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

export const ChatMessage = ({ message, currentUserId }: ChatMessageProps) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioSrcRef = useRef<string | null>(null);
  const usingBrowserSpeechRef = useRef(false);
  const didAutoAttemptRef = useRef(false);
  const mountedRef = useRef(true);
  const isSpeechMuted = useCommunicationStore((s) => s.isSpeechMuted);
  const isMyMessage = message.userId === currentUserId;
  const canSpeak = ttsEnabled && !isMyMessage && !message.text.startsWith("/");

  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>("idle");
  const speakerName = senderDisplayName(message);
  const isAgent = isAIAgentId(message.userId);

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (usingBrowserSpeechRef.current && supportsBrowserSpeech()) {
      window.speechSynthesis.cancel();
      usingBrowserSpeechRef.current = false;
    }
  }, []);

  const playBrowserFallback = useCallback((): boolean => {
    if (!supportsBrowserSpeech()) return false;
    stopAudio();
    const utterance = new SpeechSynthesisUtterance(message.text);
    utterance.pitch = speakerPitch(message.userId);
    utterance.rate = 1.0;
    usingBrowserSpeechRef.current = true;

    utterance.onstart = () => {
      if (mountedRef.current) setSpeechStatus("playing");
    };
    utterance.onend = () => {
      usingBrowserSpeechRef.current = false;
      if (mountedRef.current) setSpeechStatus("played");
    };
    utterance.onerror = () => {
      usingBrowserSpeechRef.current = false;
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
  }, [message.text, message.userId, stopAudio]);

  const playFromSrc = useCallback(
    async (src: string) => {
      stopAudio();
      const audio = new Audio(src);
      audioRef.current = audio;

      audio.onended = () => {
        if (mountedRef.current && audioRef.current === audio) {
          audioRef.current = null;
          setSpeechStatus("played");
        }
      };

      audio.onerror = (event) => {
        if (mountedRef.current && audioRef.current === audio) {
          log.warn("chat-tts", "Audio playback error event", {
            event: String(event),
            mediaError: String(audio.error),
          });
          audioRef.current = null;
          setSpeechStatus("error");
        }
      };

      try {
        await audio.play();
        if (mountedRef.current && audioRef.current === audio) {
          setSpeechStatus("playing");
        }
      } catch (playError) {
        if (mountedRef.current && audioRef.current === audio) {
          log.warn("chat-tts", "Audio play() promise rejected", {
            error: String(playError),
          });
          audioRef.current = null;
          setSpeechStatus("blocked");
        }
      }
    },
    [stopAudio],
  );

  const synthesizeAndPlay = useCallback(
    async (isManual: boolean) => {
      if (audioSrcRef.current) {
        await playFromSrc(audioSrcRef.current);
        return;
      }

      // Only call server-billed Chirp3-HD TTS when owner/open auth is active
      // and server credentials exist; otherwise use free browser speech.
      const serverTtsAllowed = canUseServerTts(useAiControlStore.getState());
      if (!serverTtsAllowed) {
        if (isManual) {
          if (!playBrowserFallback()) setSpeechStatus("error");
        } else {
          // Stay quiet in unauthenticated public sandbox unless clicked.
          setSpeechStatus("idle");
        }
        return;
      }

      setSpeechStatus("synthesizing");
      try {
        const result = await synthesizeSpeechAction({
          text: message.text,
          userId: message.userId,
        });

        if (!mountedRef.current) return;

        if (!result.ok) {
          log.warn("chat-tts", "Synthesis refused/failed", {
            reason: result.reason,
          });
          if (!playBrowserFallback()) {
            setSpeechStatus("error");
          }
          return;
        }

        const src = `data:audio/mp3;base64,${result.value.audioBase64}`;
        audioSrcRef.current = src;
        await playFromSrc(src);
      } catch (error) {
        if (mountedRef.current) {
          log.error("chat-tts", "Failed to synthesize speech", {
            error: String(error),
          });
          if (!playBrowserFallback()) {
            setSpeechStatus("error");
          }
        }
      }
    },
    [message.text, message.userId, playBrowserFallback, playFromSrc],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAudio();
    };
  }, [stopAudio]);

  useEffect(() => {
    if (!canSpeak || isSpeechMuted || didAutoAttemptRef.current) return;
    didAutoAttemptRef.current = true;
    // Skip automatic speech synthesis for historical chat replayed on join;
    // clicking the per-message Voice button still plays it on demand.
    const connectedAt = useEventStore.getState().connectedAt;
    if (message.timestamp < connectedAt - 1500) return;
    void synthesizeAndPlay(false);
    return () => {
      stopAudio();
    };
  }, [
    canSpeak,
    isSpeechMuted,
    message.id,
    message.timestamp,
    stopAudio,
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
