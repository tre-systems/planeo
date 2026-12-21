import { useShallow } from "zustand/react/shallow";

import { isAIAgentId } from "@/domain/aiAgent";
import { audioQueue } from "@/lib/audioQueue";
import {
  getVoiceControlState,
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
    serverTtsConfigured,
    budget,
    isPaused,
    isIdlePaused,
    togglePaused,
  } = useAiControlStore(
    useShallow((s) => ({
      authMode: s.authMode,
      serverAiConfigured: s.serverAiConfigured,
      serverTtsConfigured: s.serverTtsConfigured,
      budget: s.budget,
      isPaused: s.isPaused,
      isIdlePaused: s.isIdlePaused,
      togglePaused: s.togglePaused,
    })),
  );

  const isHost = isConnected && hostId === myId;
  const budgetExhausted = isServerBudgetExhausted(budget);
  const voice = getVoiceControlState({
    isSpeechMuted,
    serverTtsConfigured,
    budget,
  });
  const canRunAi =
    (authMode === "owner" || authMode === "open" || authMode === "free-tier") &&
    serverAiConfigured &&
    !budgetExhausted;
  const aiActive = isAiLoopAllowed({
    authMode,
    serverAiConfigured,
    budget,
    isPaused,
    isIdlePaused,
  });

  const budgetTooltip = budget
    ? `Daily free-tier Neurons: ${budget.aiNeuronsDaily.toLocaleString()} / ${budget.aiNeuronsDailyLimit.toLocaleString()} (resets 00:00 UTC)`
    : undefined;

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
        <button
          type="button"
          className={`status-btn${aiActive ? " status-btn--active" : ""}`}
          onClick={togglePaused}
          title={budgetTooltip}
          aria-label={aiActive ? "Pause AI agents" : "Resume AI agents"}
        >
          <span
            className={`status-dot${aiActive ? " status-dot--live" : ""}`}
            aria-hidden="true"
          />
          <span>
            {aiActive
              ? "AI Live · Gemma 4"
              : isIdlePaused
                ? "AI Idle · Resume"
                : "AI Paused · Resume"}
          </span>
        </button>
      ) : (
        <div className="status-badge" title={budgetTooltip} aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span>{budgetExhausted ? "Daily Cap · 00:00Z" : "AI Offline"}</span>
        </div>
      )}

      {ttsEnabled && (
        <button
          type="button"
          className={`status-btn${
            voice.mode === "on"
              ? " status-btn--active"
              : voice.mode === "capped"
                ? " status-btn--capped"
                : " status-btn--muted"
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
