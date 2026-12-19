import { nanoid } from "nanoid";
import { useEffect, useRef, useState } from "react";

import { AiAccessModal } from "@/components/AiAccessModal";
import { ChatToggleButton } from "@/components/ChatToggleButton";
import { ChatWindow } from "@/components/ChatWindow";
import Scene from "@/components/Scene";
import { useAiChat } from "@/hooks/useAiChat";
import { useEyesDataSynchronizer } from "@/hooks/useEyesDataSynchronizer";
import { fetchAiStatus } from "@/lib/aiClient";
import { useAiControlStore } from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";

const HomePage = () => {
  const myId = useRef(nanoid(6)).current;
  // The start gate unlocks browser audio before the 3D world mounts; lifted
  // here so the entry screen stays free of floating HUD chrome.
  const [isStarted, setIsStarted] = useState(false);
  const isChatVisible = useCommunicationStore((state) => state.isChatVisible);

  useAiChat(myId);
  useEyesDataSynchronizer(myId);

  useEffect(() => {
    void fetchAiStatus();
  }, []);

  return (
    <div className="app-shell">
      <main style={{ width: "100%", height: "100%" }}>
        <Scene
          myId={myId}
          isStarted={isStarted}
          onStart={() => {
            useAiControlStore.getState().recordActivity();
            setIsStarted(true);
          }}
        />
      </main>
      {isStarted && <ChatToggleButton />}
      {/* Kept mounted while hidden so ChatMessage's TTS playback effects keep
          firing while the drawer is collapsed. */}
      <div className="chat-drawer" hidden={!isStarted || !isChatVisible}>
        <ChatWindow myId={myId} />
      </div>
      <AiAccessModal />
    </div>
  );
};

export default HomePage;
