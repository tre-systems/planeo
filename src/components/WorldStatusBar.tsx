import { useShallow } from "zustand/react/shallow";

import { useEventStore } from "@/stores/eventStore";

export const WorldStatusBar = ({ myId }: { myId: string }) => {
  const { isConnected, hostId } = useEventStore(
    useShallow((s) => ({ isConnected: s.isConnected, hostId: s.hostId })),
  );
  const isHost = isConnected && hostId === myId;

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
