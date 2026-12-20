import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useAiControlStore } from "@/stores/aiControlStore";
import { useEventStore } from "@/stores/eventStore";

// Owns the real-time WebSocket connection lifecycle and reports Host AI
// eligibility (`hostStatus`) so hidden, manually paused, or idle-paused tabs
// yield the Host role to active foreground visitors.
export const useEventSource = (myId: string, isStarted: boolean) => {
  const connect = useEventStore((s) => s.connect);
  const disconnect = useEventStore((s) => s.disconnect);
  const sendHostStatus = useEventStore((s) => s.sendHostStatus);
  const connectionSeq = useEventStore((s) => s.connectionSeq);
  const isConnected = useEventStore((s) => s.isConnected);
  const { isPaused, isIdlePaused } = useAiControlStore(
    useShallow((s) => ({
      isPaused: s.isPaused,
      isIdlePaused: s.isIdlePaused,
    })),
  );
  const [isHidden, setIsHidden] = useState(
    () => typeof document !== "undefined" && document.hidden,
  );

  useEffect(() => {
    connect(myId);
    const onUnload = () => disconnect();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) connect(myId);
    };
    const onVisibilityChange = () => {
      const hidden = document.hidden;
      setIsHidden(hidden);
      if (!hidden) {
        useEventStore.getState().checkStreamHealth();
      }
    };
    window.addEventListener("pagehide", onUnload);
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", onUnload);
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      disconnect();
    };
  }, [connect, disconnect, myId]);

  const aiReady = isStarted && !isHidden && !isPaused && !isIdlePaused;

  useEffect(() => {
    if (!isConnected) return;
    sendHostStatus(aiReady);
  }, [aiReady, connectionSeq, isConnected, sendHostStatus]);
};
