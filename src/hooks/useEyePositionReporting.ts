import { useEffect, useRef } from "react";
import { Vector3 } from "three";

import type { Vec3 } from "@/domain/common";
import {
  ValidatedEyeUpdatePayloadSchema,
  type EyeUpdateType,
} from "@/domain/event";
import { postWorldEvent } from "@/lib/eventEgress";
import { log } from "@/lib/log";
import { useEventStore } from "@/stores/eventStore";

import { buildEyeUpdate } from "./eyePositionReport";

import type { Camera } from "@react-three/fiber";

const FORCE_POSITION_UPDATE_INTERVAL_MS = 10000;
const LOCAL_INTERVAL_MS = 100;

// Polls the camera and reports this client's eye over the wire: rounded
// change-detection every 100 ms, with a wall-clock forced keepalive every 10 s
// (so background-tab timer throttling never lets the hub reap an open tab),
// plus an immediate re-announce whenever SSE (re)connects or the tab returns
// to the foreground.
export const useEyePositionReporting = (
  myId: string,
  myName: string | undefined,
  camera: Camera | undefined,
) => {
  const isConnected = useEventStore((s) => s.isConnected);
  const lastSentRef = useRef<{ p?: Vec3 | undefined; l?: Vec3 | undefined }>(
    {},
  );
  const lastForcedAtRef = useRef(0);
  const reportFnRef = useRef<((force: boolean) => void) | null>(null);

  useEffect(() => {
    if (!camera) return;

    const userName = myName || myId;
    const direction = new Vector3();

    const report = (force: boolean) => {
      const now = Date.now();
      camera.getWorldDirection(direction);
      const built = buildEyeUpdate({
        id: myId,
        name: userName,
        position: [camera.position.x, camera.position.y, camera.position.z],
        lookDirection: [direction.x, direction.y, direction.z],
        last: lastSentRef.current,
        force,
        now,
      });
      if (!built) return;

      const parsed = ValidatedEyeUpdatePayloadSchema.safeParse(built.payload);
      if (!parsed.success) {
        log.error("sse", "Invalid eye update payload before sending", {
          details: parsed.error.flatten(),
        });
        return;
      }
      postWorldEvent(parsed.data as EyeUpdateType);
      if (built.sentP) lastSentRef.current.p = built.sentP;
      if (built.sentL) lastSentRef.current.l = built.sentL;
      if (force) lastForcedAtRef.current = now;
    };

    reportFnRef.current = report;
    lastSentRef.current = {};
    lastForcedAtRef.current = 0;
    report(true); // announce immediately on mount/camera change

    const intervalId = setInterval(() => {
      const force =
        Date.now() - lastForcedAtRef.current >=
        FORCE_POSITION_UPDATE_INTERVAL_MS;
      report(force);
    }, LOCAL_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        report(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      reportFnRef.current = null;
    };
  }, [camera, myId, myName]);

  // Immediately re-announce presence whenever SSE connects or reconnects so
  // other viewers see our eyeball right away instead of waiting up to 10 s.
  useEffect(() => {
    if (isConnected) {
      reportFnRef.current?.(true);
    }
  }, [isConnected]);
};
