import { Color, ShaderMaterial, Vector3 } from "three";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";

import { isAIAgentId } from "@/domain/aiAgent";
import { EyeUpdateType } from "@/domain/event";
import { EYE_Y_POSITION } from "@/domain/sceneConstants";
import { exposeStoreForDebug } from "@/lib/exposeStore";
import { getEyeIrisTint } from "@/lib/eyeAppearance";

import { stepEyePosition, stepSphericalGaze } from "./eyeMotion";
import { computeConversationTargets } from "./eyePairing";

// Render state for one eye. The Vector3/ShaderMaterial fields are class
// instances immer does not draft: .copy()/.lerp() mutate them in place,
// produce no new state, and notify no subscriber — they are only safe to
// read from frame loops, never through selectors expecting re-renders.
export type EyeStatus = "appearing" | "visible" | "disappearing";

export interface EyeState {
  id: string;
  name?: string | undefined;
  position: Vector3;
  targetPosition: Vector3;
  velocity: Vector3;
  lookAt: Vector3;
  targetLookAt: Vector3;
  opacity: number;
  scale: number;
  status: EyeStatus;
  material: ShaderMaterial;
  conversationalTargetId?: string | undefined;
}

export const INITIAL_SCALE = 0.01;
export const TARGET_SCALE = 1.0;
export const FADE_DURATION = 1.0;

// Eyeballs have radius 8 (minimum non-overlapping center distance = 16), so 44
// units enables natural face-to-face eye contact when two eyeballs gather nearby.
const CONVERSATION_DISTANCE_THRESHOLD = 44;

const scratchDesiredDir = new Vector3();

type EyesState = {
  managedEyes: Record<string, EyeState>;
};

type EyesActions = {
  syncEyes: (
    eyes: EyeUpdateType[],
    myId: string,
    baseShaderMaterial: ShaderMaterial,
  ) => void;
  updateEyeAnimations: (delta: number) => void;
  updateAIAgentTarget: (
    agentId: string,
    targetPosition: Vector3,
    targetLookAt: Vector3,
  ) => void;
};

export type { EyeState as ManagedEye };

export const useEyesStore = create<EyesState & EyesActions>()(
  immer((set) => ({
    managedEyes: {},

    syncEyes: (eyes, myId, baseShaderMaterial) =>
      set((state) => {
        const incomingEyeIds = new Set(eyes.map((eye) => eye.id));

        for (const eyeData of eyes) {
          if (eyeData.id === myId) continue;

          const existingEye = state.managedEyes[eyeData.id];

          if (existingEye) {
            if (eyeData.p) {
              const positionVec = new Vector3(...eyeData.p);
              positionVec.y = EYE_Y_POSITION;
              existingEye.targetPosition.copy(positionVec);
            }
            if (eyeData.l) {
              const lookAtVec = new Vector3(...eyeData.l);
              existingEye.targetLookAt.copy(lookAtVec);
            }
            if (eyeData.name) {
              existingEye.name = eyeData.name;
            }
            if (existingEye.status === "disappearing") {
              existingEye.status = "appearing";
            }
          } else {
            const positionVec = eyeData.p
              ? new Vector3(...eyeData.p)
              : new Vector3();
            positionVec.y = EYE_Y_POSITION;
            const lookAtVec = eyeData.l
              ? new Vector3(...eyeData.l)
              : new Vector3(0, EYE_Y_POSITION, 1);
            const clonedMaterial = baseShaderMaterial.clone();
            const [r, g, b] = getEyeIrisTint(eyeData.id);
            if (clonedMaterial.uniforms["uTint"]) {
              clonedMaterial.uniforms["uTint"].value = new Color(r, g, b);
            }
            state.managedEyes[eyeData.id] = {
              id: eyeData.id,
              name: eyeData.name,
              position: positionVec.clone(),
              targetPosition: positionVec.clone(),
              velocity: new Vector3(),
              lookAt: lookAtVec.clone(),
              targetLookAt: lookAtVec.clone(),
              opacity: 0,
              scale: INITIAL_SCALE,
              status: "appearing" as EyeStatus,
              material: clonedMaterial,
              conversationalTargetId: undefined,
            };
          }
        }

        // Pair up nearby eyes so each gazes at a conversational partner.
        const targets = computeConversationTargets(
          state.managedEyes,
          myId,
          CONVERSATION_DISTANCE_THRESHOLD,
        );
        for (const [id, targetId] of Object.entries(targets)) {
          const eye = state.managedEyes[id];
          if (eye) eye.conversationalTargetId = targetId;
        }

        for (const id in state.managedEyes) {
          if (id === myId) continue;
          if (!incomingEyeIds.has(id)) {
            if (state.managedEyes[id].status !== "disappearing") {
              state.managedEyes[id].status = "disappearing";
            }
          }
        }
      }),

    updateEyeAnimations: (delta) =>
      set((state) => {
        for (const id in state.managedEyes) {
          const eye = state.managedEyes[id];
          const isAgent = isAIAgentId(eye.id);

          stepEyePosition(
            eye.position,
            eye.targetPosition,
            eye.velocity,
            delta,
            isAgent,
          );

          // Determine desired gaze direction:
          // - When actively gliding across the floor, look cleanly along the
          //   intended target heading (targetLookAt - targetPosition) so wide
          //   approaches never dip behind the eyeball.
          // - When settled near a conversational partner, gaze toward them.
          const distToTarget = Math.hypot(
            eye.targetPosition.x - eye.position.x,
            eye.targetPosition.z - eye.position.z,
          );
          let usedPartner = false;
          if (eye.conversationalTargetId && distToTarget < 2.5) {
            const targetEye = state.managedEyes[eye.conversationalTargetId];
            if (targetEye && targetEye.status !== "disappearing") {
              scratchDesiredDir.subVectors(targetEye.position, eye.position);
              usedPartner = scratchDesiredDir.lengthSq() > 1e-4;
            } else {
              eye.conversationalTargetId = undefined;
            }
          }

          if (!usedPartner) {
            scratchDesiredDir.subVectors(eye.targetLookAt, eye.targetPosition);
            if (scratchDesiredDir.lengthSq() < 1e-4) {
              scratchDesiredDir.subVectors(eye.targetLookAt, eye.position);
            }
          }

          stepSphericalGaze(
            eye.position,
            eye.lookAt,
            scratchDesiredDir,
            delta,
            isAgent,
          );

          if (eye.status === "appearing") {
            eye.opacity += delta / FADE_DURATION;
            eye.scale =
              INITIAL_SCALE +
              (TARGET_SCALE - INITIAL_SCALE) * Math.min(eye.opacity, 1);

            if (eye.opacity >= 1) {
              eye.opacity = 1;
              eye.scale = TARGET_SCALE;
              eye.status = "visible";
            }
          } else if (eye.status === "disappearing") {
            eye.opacity -= delta / FADE_DURATION;
            eye.scale =
              INITIAL_SCALE +
              (TARGET_SCALE - INITIAL_SCALE) * Math.max(eye.opacity, 0);

            if (eye.opacity <= 0) {
              // The material is a per-eye clone rendered via <primitive>, so
              // R3F won't dispose it — release the GPU program reference here.
              eye.material.dispose();
              delete state.managedEyes[id];
              continue;
            }
          }
        }
      }),

    updateAIAgentTarget: (agentId, targetPosition, targetLookAt) =>
      set((state) => {
        const eye = state.managedEyes[agentId];
        if (eye) {
          eye.targetPosition.copy(targetPosition);
          eye.targetLookAt.copy(targetLookAt);
          eye.conversationalTargetId = undefined;
        }
      }),
  })),
);

exposeStoreForDebug("__eyesStore", useEyesStore);
