import { useEffect, useMemo, useState } from "react";
import { TextureLoader, Texture } from "three";

import { WIRE_FORMAT_VERSION } from "@/domain/common";
import { EyeUpdateType } from "@/domain/event";
import {
  EYE_MAX_AGE_MS,
  EYE_PURGE_INTERVAL_MS,
} from "@/domain/realtimeConstants";
import { createEyeShaderMaterial, EYE_TEXTURE_PATH } from "@/lib/eyeMaterial";
import { log } from "@/lib/log";
import { useEyesStore } from "@/stores/eyesStore";
import { useRawEyeEventStore } from "@/stores/rawEyeEventStore";

export const useEyesDataSynchronizer = (myId: string) => {
  const rawEyesData = useRawEyeEventStore((state) => state.eyes);
  const { syncEyes } = useEyesStore.getState();
  const [eyeTexture, setEyeTexture] = useState<Texture | null>(null);

  useEffect(() => {
    const intervalId = setInterval(() => {
      useRawEyeEventStore.getState().removeStaleEyes(EYE_MAX_AGE_MS);
    }, EYE_PURGE_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, []);

  useEffect(() => {
    const loader = new TextureLoader();
    loader.load(
      EYE_TEXTURE_PATH,
      (texture) => {
        setEyeTexture(texture);
      },
      undefined,
      (error) => {
        log.error("eyes", "Failed to load eye texture", {
          error: String(error),
        });
      },
    );
  }, []);

  const baseShaderMaterial = useMemo(() => {
    if (!eyeTexture) return null;
    return createEyeShaderMaterial(eyeTexture, [1, 1, 1], 1.0);
  }, [eyeTexture]);

  useEffect(() => {
    // Material not ready (eye texture still loading) — nothing to sync yet.
    if (!baseShaderMaterial) return;

    const transformedDataArray: EyeUpdateType[] = Object.entries(
      rawEyesData,
    ).map(([id, data]) => ({
      v: WIRE_FORMAT_VERSION,
      type: "eyeUpdate" as const,
      id,
      p: data.p,
      l: data.l,
      name: data.name,
      t: data.t,
    }));
    // Sync even when empty so eyesStore clears eyes as rawEyesData empties.
    syncEyes(transformedDataArray, myId, baseShaderMaterial);
  }, [rawEyesData, myId, baseShaderMaterial, syncEyes]);
};
