import { nanoid } from "nanoid";
import { useEffect, useRef, useState } from "react";

import { ChatToggleButton } from "@/components/ChatToggleButton";
import { ChatWindow } from "@/components/ChatWindow";
import { LiveCaptions } from "@/components/LiveCaptions";
import Scene from "@/components/Scene";
import { useAiChat } from "@/hooks/useAiChat";
import { useEyesDataSynchronizer } from "@/hooks/useEyesDataSynchronizer";
import { fetchAiStatus } from "@/lib/aiClient";
import { unlockAudioPlayback } from "@/lib/audioQueue";
import {
  readSavedDisplayName,
  sanitizeDisplayName,
  writeSavedDisplayName,
} from "@/lib/eyeAppearance";
import {
  isServerBudgetExhausted,
  isTtsBudgetExhausted,
  useAiControlStore,
} from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";

const HomePage = () => {
  const myId = useRef(nanoid(6)).current;
  const [savedName, setSavedName] = useState(() => readSavedDisplayName());
  const myName = sanitizeDisplayName(savedName, myId);
  // The start gate unlocks browser audio before the 3D world mounts; lifted
  // here so the entry screen stays free of floating HUD chrome.
  const [isStarted, setIsStarted] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const isChatVisible = useCommunicationStore((state) => state.isChatVisible);
  const statusLoaded = useAiControlStore((state) => state.statusLoaded);
  const budgetExhausted = useAiControlStore((state) =>
    isServerBudgetExhausted(state.budget),
  );
  const ttsCapped = useAiControlStore(
    (state) => state.serverTtsConfigured && isTtsBudgetExhausted(state.budget),
  );

  useAiChat(myId);
  useEyesDataSynchronizer(myId);

  useEffect(() => {
    void fetchAiStatus();
  }, []);

  // When a rolling or UTC-daily cap pauses free-tier AI or voices, poll status
  // every 60 s so the HUD and agents recover automatically once slots free up.
  useEffect(() => {
    if (!statusLoaded || (!budgetExhausted && !ttsCapped)) return;
    const id = window.setInterval(() => {
      void fetchAiStatus();
    }, 60_000);
    return () => window.clearInterval(id);
  }, [statusLoaded, budgetExhausted, ttsCapped]);

  // Retry priming browser audio on any user gesture if the initial Start
  // unlock was rejected (cheap no-op once unlocked).
  useEffect(() => {
    if (!isStarted) return;
    const prime = () => unlockAudioPlayback();
    window.addEventListener("pointerdown", prime, { passive: true });
    window.addEventListener("keydown", prime, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", prime);
      window.removeEventListener("keydown", prime);
    };
  }, [isStarted]);

  const handleStart = (chosenName: string) => {
    const trimmed = chosenName.trim();
    writeSavedDisplayName(trimmed);
    setSavedName(trimmed);
    document.documentElement.dataset["planeoStarted"] = "true";
    unlockAudioPlayback();
    useAiControlStore.getState().recordActivity();
    setStartedAt(Date.now());
    setIsStarted(true);
  };

  return (
    <div className="app-shell">
      <main style={{ width: "100%", height: "100%" }}>
        <Scene
          myId={myId}
          myName={myName}
          savedName={savedName}
          isStarted={isStarted}
          onStart={handleStart}
        />
      </main>
      {isStarted && !isChatVisible && <LiveCaptions />}
      {isStarted && <ChatToggleButton />}
      {/* Kept mounted while hidden so ChatMessage's TTS playback effects keep
          firing while the drawer is collapsed. */}
      <div className="chat-drawer" hidden={!isStarted || !isChatVisible}>
        <ChatWindow
          myId={myId}
          myName={myName}
          isStarted={isStarted}
          startedAt={startedAt}
        />
      </div>
    </div>
  );
};

export default HomePage;
