import { useEffect } from "react";

import { useEventStore } from "@/stores/eventStore";

// Owns the SSE connection lifecycle. Inbound events fan out directly to the
// owning stores inside eventStore._handleMessage; also closes cleanly on
// pagehide so closing a tab triggers instant `eyeLeave` + host handoff.
export const useEventSource = (myId: string) => {
  const connectToEventSource = useEventStore((s) => s.connect);
  const disconnectFromEventSource = useEventStore((s) => s.disconnect);

  useEffect(() => {
    connectToEventSource(myId);
    const onUnload = () => disconnectFromEventSource();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) connectToEventSource(myId);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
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
      disconnectFromEventSource();
    };
  }, [connectToEventSource, disconnectFromEventSource, myId]);
};
