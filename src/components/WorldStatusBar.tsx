import { useShallow } from "zustand/react/shallow";

import { isAIAgentId } from "@/domain/aiAgent";
import { audioQueue } from "@/lib/audioQueue";
import {
  isAiLoopAllowed,
  isServerBudgetExhausted,
  useAiControlStore,
} from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEventStore } from "@/stores/eventStore";
import { useRawEyeEventStore } from "@/stores/rawEyeEventStore";

const ttsEnabled = import.meta.env["VITE_TTS_ENABLED"] !== "false";

export const WorldStatusBar = ({ myId }: { myId: string }) => {
  const { isConnected, hostId } = useEventStore(
    useShallow((s) => ({ isConnected: s.isConnected, hostId: s.hostId })),
  );
  const otherHumansCount = useRawEyeEventStore((s) => {
    let count = 0;
    for (const id of Object.keys(s.eyes)) {
      if (id !== myId && !isAIAgentId(id)) count += 1;
    }
    return count;
  });
  const totalHumans = otherHumansCount + 1;
  const { isSpeechMuted, toggleSpeechMuted } = useCommunicationStore(
    useShallow((s) => ({
      isSpeechMuted: s.isSpeechMuted,
      toggleSpeechMuted: s.toggleSpeechMuted,
    })),
  );
  const {
    authMode,
    serverAiConfigured,
    activeProvider,
    budget,
    isPaused,
    isIdlePaused,
    togglePaused,
    setModalOpen,
  } = useAiControlStore(
    useShallow((s) => ({
      authMode: s.authMode,
      serverAiConfigured: s.serverAiConfigured,
      activeProvider: s.activeProvider,
      budget: s.budget,
      isPaused: s.isPaused,
      isIdlePaused: s.isIdlePaused,
      togglePaused: s.togglePaused,
      setModalOpen: s.setModalOpen,
    })),
  );

  const isHost = isConnected && hostId === myId;
  const budgetExhausted =
    authMode !== "byok" && isServerBudgetExhausted(budget);
  const canRunAi =
    authMode === "byok" ||
    ((authMode === "owner" ||
      authMode === "open" ||
      authMode === "free-tier") &&
      serverAiConfigured &&
      !budgetExhausted);
  const aiActive = isAiLoopAllowed({
    authMode,
    serverAiConfigured,
    budget,
    isPaused,
    isIdlePaused,
  });

  const activeLabel =
    authMode === "byok"
      ? "AI Live · BYOK"
      : activeProvider === "workers-ai"
        ? "AI Live · Gemma 4"
        : "AI Live";

  return (
    <div className="status-bar" aria-label="World status and shortcuts">
      <div className="status-pill" aria-live="polite">
        <span
          className={`status-dot${isConnected ? " status-dot--live" : ""}`}
          aria-hidden="true"
        />
        <span>{isConnected ? "Live" : "Connecting"}</span>
        {isConnected && (
          <span className="status-role">
            · {isHost ? "Host" : "Viewer"}
            {totalHumans > 1 ? ` · ${totalHumans} online` : ""}
          </span>
        )}
      </div>

      {canRunAi ? (
        <div className="ai-pill-group">
          <button
            type="button"
            className={`status-btn${aiActive ? " status-btn--active" : ""}`}
            onClick={togglePaused}
            aria-label={aiActive ? "Pause AI agents" : "Resume AI agents"}
          >
            <span
              className={`status-dot${aiActive ? " status-dot--live" : ""}`}
              aria-hidden="true"
            />
            <span>
              {aiActive
                ? activeLabel
                : isIdlePaused
                  ? "AI Idle · Resume"
                  : "AI Paused · Resume"}
            </span>
          </button>
          <button
            type="button"
            className="status-btn"
            onClick={() => setModalOpen(true)}
            aria-label="AI access and budget settings"
          >
            Key
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="status-btn"
          onClick={() => setModalOpen(true)}
        >
          <span className="status-dot" aria-hidden="true" />
          <span>
            {budgetExhausted ? "Free Cap · Add Key" : "AI Sleeping · Unlock"}
          </span>
        </button>
      )}

      {ttsEnabled && (
        <button
          type="button"
          className={`status-btn${!isSpeechMuted ? " status-btn--active" : ""}`}
          aria-pressed={!isSpeechMuted}
          aria-label={
            isSpeechMuted ? "Unmute agent voices" : "Mute agent voices"
          }
          onClick={() => {
            if (!isSpeechMuted) audioQueue.stopAll();
            toggleSpeechMuted();
          }}
        >
          <span
            className={`status-dot${!isSpeechMuted ? " status-dot--live" : ""}`}
            aria-hidden="true"
          />
          <span>{isSpeechMuted ? "Muted" : "Voice On"}</span>
        </button>
      )}

      <div className="controls-pill" aria-hidden="true">
        <span>
          <kbd className="keycap">Drag</kbd> look
        </span>
        <span>
          <kbd className="keycap">W</kbd>/<kbd className="keycap">S</kbd> move
        </span>
        <span>
          <kbd className="keycap">A</kbd>/<kbd className="keycap">D</kbd> turn
        </span>
        <span>
          <kbd className="keycap">Q</kbd>/<kbd className="keycap">E</kbd> strafe
        </span>
      </div>
    </div>
  );
};
