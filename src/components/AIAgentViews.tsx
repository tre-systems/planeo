import { useShallow } from "zustand/react/shallow";

import { getEyeLabelColor } from "@/lib/eyeAppearance";
import { useAIVisionStore } from "@/stores/aiVisionStore";
import { useEventStore } from "@/stores/eventStore";

const MAX_AI_VIEWS = 3;

export const AIAgentViews = ({ myId }: { myId: string }) => {
  const aiAgentViews = useAIVisionStore(useShallow((s) => s.aiAgentViews));
  const { agents, isHost, isConnected } = useEventStore(
    useShallow((s) => ({
      agents: s.agents,
      isHost: s.isConnected && s.hostId === myId,
      isConnected: s.isConnected,
    })),
  );
  const visibleAgents = agents.slice(0, MAX_AI_VIEWS);

  return (
    <aside className="agent-hud" aria-label="AI agent viewpoints">
      {visibleAgents.map((agent) => {
        const imageDataUrl = aiAgentViews[agent.id];
        const displayName = agent.displayName || agent.id;
        const accentColor = getEyeLabelColor(agent.id);
        const placeholderText = !isConnected
          ? "Connecting…"
          : isHost
            ? "Rendering view…"
            : "Host-only POV";

        return (
          <figure key={agent.id} className="agent-view-card">
            <div className="agent-view-frame">
              {imageDataUrl ? (
                <img
                  src={imageDataUrl}
                  alt={`View from ${displayName}`}
                  className="agent-view-img"
                />
              ) : (
                <p className="agent-view-placeholder">{placeholderText}</p>
              )}
            </div>
            <figcaption className="agent-view-meta">
              <span className="agent-view-name">
                <span
                  className={`agent-dot${imageDataUrl ? " agent-dot--live" : ""}`}
                  style={
                    imageDataUrl
                      ? {
                          backgroundColor: accentColor,
                          boxShadow: `0 0 8px ${accentColor}`,
                        }
                      : undefined
                  }
                  aria-hidden="true"
                />
                <span>{displayName}</span>
              </span>
              <span className="agent-view-tag">
                {imageDataUrl ? "POV" : isHost ? "WAIT" : "VIEWER"}
              </span>
            </figcaption>
          </figure>
        );
      })}
    </aside>
  );
};
