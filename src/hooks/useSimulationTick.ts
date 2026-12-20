// Single top-level animation tick unifying the store/controller updaters
// (eyesStore, boxStore, useAIAgentController) and 3D spatial audio listener /
// speaker tracking under one clamped delta so ordering stays consistent.
import { useFrame, useThree } from "@react-three/fiber";
import { Vector3 } from "three";

import { audioQueue } from "@/lib/audioQueue";
import { useBoxStore } from "@/stores/boxStore";
import { useEyesStore } from "@/stores/eyesStore";

import { useAIAgentController } from "./useAIAgentController";

const MAX_FRAME_DELTA_SECONDS = 0.1;
const scratchForward = new Vector3();

export const SimulationTick = ({ myId }: { myId: string }) => {
  const { camera } = useThree();
  const tickAgents = useAIAgentController(myId);

  useFrame((_, delta) => {
    const clampedDelta = Math.min(delta, MAX_FRAME_DELTA_SECONDS);
    useEyesStore.getState().updateEyeAnimations(clampedDelta);
    useBoxStore.getState().updateBoxAnimations(clampedDelta);
    tickAgents(Date.now());

    // Keep the Web Audio 3D listener and active speaker panner locked to the
    // live Three.js camera and speaking agent eyeball coordinates.
    const activeSpeakerId = audioQueue.getActiveSpeakerId();
    if (activeSpeakerId) {
      camera.getWorldDirection(scratchForward);
      audioQueue.updateListenerPose(
        [camera.position.x, camera.position.y, camera.position.z],
        [scratchForward.x, scratchForward.y, scratchForward.z],
        [0, 1, 0],
      );
      const speakerEye = useEyesStore.getState().managedEyes[activeSpeakerId];
      if (speakerEye) {
        audioQueue.updateSourcePosition([
          speakerEye.position.x,
          speakerEye.position.y,
          speakerEye.position.z,
        ]);
      } else {
        audioQueue.updateSourcePosition(null);
      }
    }
  });

  return null;
};
