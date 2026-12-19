// Single top-level animation tick unifying the three store/controller updaters
// (eyesStore, boxStore, and useAIAgentController) under one clamped delta so
// frame-rate handling and ordering stay consistent.
import { useFrame } from "@react-three/fiber";

import { useBoxStore } from "@/stores/boxStore";
import { useEyesStore } from "@/stores/eyesStore";

import { useAIAgentController } from "./useAIAgentController";

const MAX_FRAME_DELTA_SECONDS = 0.1;

export const SimulationTick = ({ myId }: { myId: string }) => {
  const tickAgents = useAIAgentController(myId);

  useFrame((_, delta) => {
    const clampedDelta = Math.min(delta, MAX_FRAME_DELTA_SECONDS);
    useEyesStore.getState().updateEyeAnimations(clampedDelta);
    useBoxStore.getState().updateBoxAnimations(clampedDelta);
    tickAgents(Date.now());
  });

  return null;
};
