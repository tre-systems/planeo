import { getEyeLabelColor } from "@/lib/eyeAppearance";
import { useCommunicationStore } from "@/stores/communicationStore";

// Minimal bottom-center live subtitle pill shown while an agent is speaking
// and the chat drawer is collapsed. Clicking opens the shared chat drawer.
export const LiveCaptions = () => {
  const activeSpeech = useCommunicationStore((s) => s.activeSpeech);
  const setChatVisible = useCommunicationStore((s) => s.setChatVisible);

  if (!activeSpeech) return null;

  const accent = getEyeLabelColor(activeSpeech.speakerId);

  return (
    <div className="live-captions-wrap" role="status" aria-live="polite">
      <button
        type="button"
        className="live-captions-pill"
        onClick={() => setChatVisible(true)}
        aria-label={`Open chat — ${activeSpeech.speakerName} says: ${activeSpeech.text}`}
      >
        <span className="live-captions-speaker" style={{ color: accent }}>
          <span
            className="live-captions-dot"
            style={{ backgroundColor: accent, boxShadow: `0 0 8px ${accent}` }}
            aria-hidden="true"
          />
          {activeSpeech.audible && (
            <span className="speech-bars" aria-hidden="true">
              <span className="speech-bar" />
              <span className="speech-bar" />
              <span className="speech-bar" />
            </span>
          )}
          <span>{activeSpeech.speakerName}</span>
        </span>
        <span className="live-captions-text">{activeSpeech.text}</span>
      </button>
    </div>
  );
};
