import { useShallow } from "zustand/react/shallow";

import { getEyeLabelColor } from "@/lib/eyeAppearance";
import { useAiControlStore } from "@/stores/aiControlStore";
import { useAIVisionStore } from "@/stores/aiVisionStore";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEventStore } from "@/stores/eventStore";

const MAX_AI_VIEWS = 3;

export const AIAgentViews = ({ myId }: { myId: string }) => {
  const aiAgentViews = useAIVisionStore(useShallow((s) => s.aiAgentViews));
  const activeSpeakerId = useCommunicationStore(
    (s) => s.activeSpeech?.speakerId ?? null,
  );
  const { agents, isHost, isConnected } = useEventStore(
    useShallow((s) => ({
      agents: s.agents,
      isHost: s.isConnected && s.hostId === myId,
      isConnected: s.isConnected,
    })),
  );
  const visibleAgents = agents.slice(0, MAX_AI_VIEWS);

  const handleGlideToAgent = (agentId: string) => {
    useAiControlStore.getState().recordActivity();
    window.dispatchEvent(
      new CustomEvent("planeo:glide", { detail: { agentId } }),
    );
  };

  return (
    <aside className="agent-hud" aria-label="AI agent viewpoints">
      {visibleAgents.map((agent) => {
        const imageDataUrl = aiAgentViews[agent.id];
        const displayName = agent.displayName || agent.id;
        const accentColor = getEyeLabelColor(agent.id);
        const isSpeaking = activeSpeakerId === agent.id;
        const placeholderText = !isConnected
          ? "Connecting…"
          : isHost
            ? "Rendering view…"
            : "Host-only POV";

        return (
          <button
            key={agent.id}
            type="button"
            className="agent-view-card"
            onClick={() => handleGlideToAgent(agent.id)}
            title={`Glide camera over to ${displayName}`}
            aria-label={`Glide camera over to ${displayName}`}
            style={
              isSpeaking
                ? {
                    borderColor: accentColor,
                    boxShadow: `0 0 18px ${accentColor}44, 0 8px 24px rgba(0, 0, 0, 0.45)`,
                  }
                : undefined
            }
          >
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
            <div className="agent-view-meta">
              <span className="agent-view-name">
                <span
                  className={`agent-dot${imageDataUrl || isSpeaking ? " agent-dot--live" : ""}`}
                  style={
                    imageDataUrl || isSpeaking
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
                {isSpeaking
                  ? "LIVE"
                  : imageDataUrl
                    ? "POV"
                    : isHost
                      ? "WAIT"
                      : "GO"}
              </span>
            </div>
          </button>
        );
      })}
    </aside>
  );
};
