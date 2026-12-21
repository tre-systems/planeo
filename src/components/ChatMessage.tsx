import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { isAIAgentId, senderDisplayName } from "@/domain/aiAgent";
import type { Message } from "@/domain/message";
import { fetchAgentSpeechBlob, fetchAiStatus } from "@/lib/aiClient";
import { audioQueue } from "@/lib/audioQueue";
import {
  getSpeechButtonPresentation,
  resolveAutoSpeechPlan,
  resolveManualSpeechPlan,
  startVerifiedBrowserSpeech,
  type BrowserSpeechHandle,
  type SpeechOrigin,
  type SpeechStatus,
} from "@/lib/chatSpeech";
import { log } from "@/lib/log";
import {
  canFetchCachedServerTts,
  canUseServerTts,
  getTtsCapTooltip,
  isTtsBudgetExhausted,
  useAiControlStore,
} from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";

const ttsEnabled = import.meta.env["VITE_TTS_ENABLED"] !== "false";
const SILENT_CAPTION_DURATION_MS = 7_000;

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
  const browserSpeechHandleRef = useRef<BrowserSpeechHandle | null>(null);
  const unregisterExternalStopRef = useRef<(() => void) | null>(null);
  const serverCacheMissedRef = useRef(false);
  const didAutoAttemptRef = useRef(false);
  const silentCaptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const mountedRef = useRef(true);

  const isSpeechMuted = useCommunicationStore((s) => s.isSpeechMuted);
  const liveReceivedAt = useCommunicationStore(
    (s) => s.liveReceivedAt[message.id],
  );
  const { statusLoaded, serverTtsConfigured, budget } = useAiControlStore(
    useShallow((s) => ({
      statusLoaded: s.statusLoaded,
      serverTtsConfigured: s.serverTtsConfigured,
      budget: s.budget,
    })),
  );
  const isTtsCapped = serverTtsConfigured && isTtsBudgetExhausted(budget);
  const capTooltip = isTtsCapped ? getTtsCapTooltip(budget) : undefined;

  const isMyMessage = message.userId === currentUserId;
  const isAgent = isAIAgentId(message.userId);
  const canSpeak = ttsEnabled && !isMyMessage && !message.text.startsWith("/");

  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>("idle");
  const [speechOrigin, setSpeechOrigin] = useState<SpeechOrigin>(null);
  const speakerName = senderDisplayName(message);

  const clearBrowserSpeech = useCallback(() => {
    unregisterExternalStopRef.current?.();
    unregisterExternalStopRef.current = null;
    if (browserSpeechHandleRef.current) {
      browserSpeechHandleRef.current.cancel();
      browserSpeechHandleRef.current = null;
      if (mountedRef.current) {
        setSpeechStatus((prev) =>
          prev === "playing"
            ? "played"
            : prev === "synthesizing"
              ? "idle"
              : prev,
        );
      }
    }
  }, []);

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
    }, SILENT_CAPTION_DURATION_MS);
  }, [message.id, message.text, message.userId, speakerName]);

  const stopAudio = useCallback(() => {
    audioQueue.stop(message.id);
    if (silentCaptionTimerRef.current) {
      clearTimeout(silentCaptionTimerRef.current);
      silentCaptionTimerRef.current = null;
    }
    clearBrowserSpeech();
    useCommunicationStore.getState().clearActiveSpeech(message.id);
  }, [clearBrowserSpeech, message.id]);

  // Verified local Web Speech fallback: waits for `onstart` before claiming
  // active playback, ignores our own cancel errors, and falls back to `capped`
  // (for capped agent lines) or `error` if the browser never actually speaks.
  const playBrowserFallback = useCallback(
    (fallbackFailureStatus: "capped" | "error") => {
      if (!supportsBrowserSpeech()) {
        setSpeechOrigin(null);
        setSpeechStatus(fallbackFailureStatus);
        return;
      }

      audioQueue.stopAll();
      clearBrowserSpeech();
      setSpeechOrigin("browser");
      setSpeechStatus("synthesizing");

      const handle = startVerifiedBrowserSpeech({
        text: message.text,
        pitch: speakerPitch(message.userId),
        rate: 1.0,
        synthesis: window.speechSynthesis,
        createUtterance: (text) => new SpeechSynthesisUtterance(text),
        onStart: () => {
          if (!mountedRef.current) return;
          if (silentCaptionTimerRef.current) {
            clearTimeout(silentCaptionTimerRef.current);
            silentCaptionTimerRef.current = null;
          }
          setSpeechOrigin("browser");
          setSpeechStatus("playing");
          useCommunicationStore.getState().setActiveSpeech({
            messageId: message.id,
            speakerId: message.userId,
            speakerName,
            text: message.text,
            audible: true,
          });
        },
        onEnd: () => {
          unregisterExternalStopRef.current?.();
          unregisterExternalStopRef.current = null;
          browserSpeechHandleRef.current = null;
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) {
            setSpeechOrigin("browser");
            setSpeechStatus("played");
          }
        },
        onBlocked: () => {
          unregisterExternalStopRef.current?.();
          unregisterExternalStopRef.current = null;
          browserSpeechHandleRef.current = null;
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) {
            setSpeechStatus("blocked");
          }
        },
        onUnavailable: () => {
          unregisterExternalStopRef.current?.();
          unregisterExternalStopRef.current = null;
          browserSpeechHandleRef.current = null;
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) {
            setSpeechOrigin(null);
            setSpeechStatus(fallbackFailureStatus);
          }
        },
      });

      browserSpeechHandleRef.current = handle;
      unregisterExternalStopRef.current = audioQueue.registerExternalStop(
        () => {
          handle.cancel();
          browserSpeechHandleRef.current = null;
          unregisterExternalStopRef.current?.();
          unregisterExternalStopRef.current = null;
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) {
            setSpeechStatus((prev) => (prev === "playing" ? "played" : "idle"));
          }
        },
      );
    },
    [clearBrowserSpeech, message.id, message.text, message.userId, speakerName],
  );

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
          if (mountedRef.current) {
            setSpeechOrigin("server");
            setSpeechStatus("playing");
          }
        },
        onEnd: () => {
          useCommunicationStore.getState().clearActiveSpeech(message.id);
          if (mountedRef.current) {
            setSpeechOrigin("server");
            setSpeechStatus("played");
          }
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
      const aiState = useAiControlStore.getState();
      const serverTtsAllowed = canUseServerTts(aiState);
      const cappedNow =
        aiState.serverTtsConfigured && isTtsBudgetExhausted(aiState.budget);

      if (!isManual) {
        const autoPlan = resolveAutoSpeechPlan({
          isAgent,
          isSpeechMuted: useCommunicationStore.getState().isSpeechMuted,
          canUseServer: serverTtsAllowed,
        });
        if (autoPlan === "skip") return;
        if (autoPlan === "silent-caption") {
          showSilentCaption();
          setSpeechStatus("idle");
          return;
        }
      } else {
        const manualPlan = resolveManualSpeechPlan({
          hasCachedObjectUrl: objectUrlRef.current !== null,
          isAgent,
          canUseServer: serverTtsAllowed,
          canCheckServerCache: canFetchCachedServerTts(aiState),
          serverCacheAlreadyMissed: serverCacheMissedRef.current,
        });
        if (manualPlan === "replay-object-url" && objectUrlRef.current) {
          playQueuedSrc(objectUrlRef.current, true);
          return;
        }
        if (manualPlan === "browser-fallback") {
          playBrowserFallback(isAgent && cappedNow ? "capped" : "error");
          return;
        }
      }

      const cachedOnly = isManual && !serverTtsAllowed;
      setSpeechStatus("synthesizing");
      try {
        const result = await fetchAgentSpeechBlob(
          message.id,
          cachedOnly ? { cachedOnly: true } : undefined,
        );
        if (!mountedRef.current) return;

        if (!result.ok) {
          log.warn("chat-tts", "Shared agent audio unavailable", {
            messageId: message.id,
            reason: result.reason,
            cachedOnly,
          });
          if (cachedOnly) {
            serverCacheMissedRef.current = true;
          }
          if (result.reason === "rate-limited" && !cappedNow) {
            void fetchAiStatus();
          }
          if (isManual) {
            const failureStatus: "capped" | "error" =
              result.reason === "rate-limited" || cappedNow
                ? "capped"
                : "error";
            playBrowserFallback(failureStatus);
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

        serverCacheMissedRef.current = false;
        const url = URL.createObjectURL(result.value.blob);
        objectUrlRef.current = url;
        setSpeechOrigin("server");
        playQueuedSrc(url, isManual);
      } catch (error) {
        if (mountedRef.current) {
          log.error("chat-tts", "Failed to load shared agent audio", {
            error: String(error),
          });
          if (isManual) {
            playBrowserFallback(cappedNow ? "capped" : "error");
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

  // If the server voice cap clears (e.g. rolling hour or 00:00 UTC reset),
  // allow this message to fetch neural audio again instead of staying capped.
  useEffect(() => {
    if (!isTtsCapped) {
      serverCacheMissedRef.current = false;
      setSpeechStatus((prev) => (prev === "capped" ? "idle" : prev));
    }
  }, [isTtsCapped]);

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
  // clock skew can never silence live agent voices; muted or capped sessions
  // still flash a live caption + speaking halo for newly arriving agent lines.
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

  const button = getSpeechButtonPresentation({
    speechStatus,
    speechOrigin,
    speakerName,
    isAgent,
    isTtsCapped,
    capTooltip,
  });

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
            className={`speech-btn${button.modifierClass}`}
            aria-label={button.ariaLabel}
            aria-description={button.title}
            title={button.title}
            disabled={button.disabled}
            onClick={handleSpeechClick}
          >
            {button.showSpinner && (
              <span className="speech-spinner" aria-hidden="true" />
            )}
            {button.showBars && (
              <span className="speech-bars" aria-hidden="true">
                <span className="speech-bar" />
                <span className="speech-bar" />
                <span className="speech-bar" />
              </span>
            )}
            <span>{button.text}</span>
          </button>
        )}
      </div>
      <p className="chat-msg-text">{message.text}</p>
    </article>
  );
};
