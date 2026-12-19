import { useShallow } from "zustand/react/shallow";

import { isAiLoopAllowed, useAiControlStore } from "@/stores/aiControlStore";
import { useEventStore } from "@/stores/eventStore";

export const WorldStatusBar = ({ myId }: { myId: string }) => {
  const { isConnected, hostId } = useEventStore(
    useShallow((s) => ({ isConnected: s.isConnected, hostId: s.hostId })),
  );
  const {
    authMode,
    serverAiConfigured,
    isPaused,
    isIdlePaused,
    togglePaused,
    setModalOpen,
  } = useAiControlStore(
    useShallow((s) => ({
      authMode: s.authMode,
      serverAiConfigured: s.serverAiConfigured,
      isPaused: s.isPaused,
      isIdlePaused: s.isIdlePaused,
      togglePaused: s.togglePaused,
      setModalOpen: s.setModalOpen,
    })),
  );

  const isHost = isConnected && hostId === myId;
  const canRunAi =
    authMode === "byok" ||
    ((authMode === "owner" || authMode === "open") && serverAiConfigured);
  const aiActive = isAiLoopAllowed({
    authMode,
    serverAiConfigured,
    isPaused,
    isIdlePaused,
  });

  return (
    <div className="status-bar" aria-label="World status and shortcuts">
      <div className="status-pill" aria-live="polite">
        <span
          className={`status-dot${isConnected ? " status-dot--live" : ""}`}
          aria-hidden="true"
        />
        <span>{isConnected ? "Live" : "Connecting"}</span>
        {isConnected && (
          <span className="status-role">· {isHost ? "Host" : "Viewer"}</span>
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
                ? authMode === "byok"
                  ? "AI Active (BYOK)"
                  : "AI Active"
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
          <span>AI Sleeping · Unlock</span>
        </button>
      )}

      <div className="controls-pill" aria-hidden="true">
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
