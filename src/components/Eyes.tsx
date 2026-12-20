import { useFrame, useThree } from "@react-three/fiber";
import { type RapierRigidBody } from "@react-three/rapier";
import React, { useRef, useEffect } from "react";
import { Vector3, Quaternion, Matrix4 } from "three";
import { useShallow } from "zustand/react/shallow";

import { isAIAgentId } from "@/domain/aiAgent";
import { EYE_Y_POSITION } from "@/domain/sceneConstants";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEyesStore, ManagedEye } from "@/stores/eyesStore";

import { Eye } from "./Eye";

// Scratch objects reused across every eye every frame (the loop is
// synchronous, so sharing is safe) — avoids per-frame GC churn.
const UP = new Vector3(0, 1, 0);
const LOCAL_FORWARD = new Vector3(0, 0, -1);
const LOCAL_RIGHT = new Vector3(1, 0, 0);
const scratchCurrentPosition = new Vector3();
const scratchTargetPosition = new Vector3();
const scratchEyePosition = new Vector3();
const scratchLookPoint = new Vector3();
const scratchLookDir = new Vector3();
const scratchRightAxis = new Vector3();
const scratchTargetRotation = new Quaternion();
const scratchTiltRotation = new Quaternion();
const scratchTiltAxis = new Vector3();
const scratchMatrix = new Matrix4();

const SPEAKER_GLANCE_MAX_DIST = 115;
const VISITOR_GLANCE_MAX_DIST = 52;
const MOVING_SPEED_THRESHOLD = 3.5;

interface AgentIdleMotionState {
  phase: number;
  nextSaccadeAt: number;
  saccadeYaw: number;
  saccadePitch: number;
  renderedQuat: Quaternion;
  initialized: boolean;
}

const hashStringPhase = (id: string): number => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 6283) / 1000;
};

export const Eyes = () => {
  const { camera } = useThree();
  const refs = useRef<Record<string, React.RefObject<RapierRigidBody | null>>>(
    {},
  );
  const motionRef = useRef<Record<string, AgentIdleMotionState>>({});

  const managedEyes = useEyesStore(useShallow((s) => s.managedEyes));
  const activeSpeakerId = useCommunicationStore(
    (s) => s.activeSpeech?.speakerId ?? null,
  );

  useEffect(() => {
    const currentKeys = Object.keys(refs.current);
    const managedKeys = Object.keys(managedEyes);

    managedKeys.forEach((id) => {
      if (!refs.current[id]) {
        refs.current[id] = React.createRef<RapierRigidBody | null>();
      }
      if (!motionRef.current[id]) {
        motionRef.current[id] = {
          phase: hashStringPhase(id),
          nextSaccadeAt: 1.5 + (hashStringPhase(id) % 2.4),
          saccadeYaw: 0,
          saccadePitch: 0,
          renderedQuat: new Quaternion(),
          initialized: false,
        };
      }
    });

    currentKeys.forEach((id) => {
      if (!managedEyes[id]) {
        delete refs.current[id];
        delete motionRef.current[id];
      }
    });
  }, [managedEyes]);

  useFrame(({ clock }, delta) => {
    // Store animations advance in the single top-level SimulationTick loop.
    const latestEyes = useEyesStore.getState().managedEyes;
    const currentSpeakerId =
      useCommunicationStore.getState().activeSpeech?.speakerId ?? null;
    const elapsed = clock.getElapsedTime();
    const dt = Math.min(Math.max(delta, 0.001), 0.1);

    for (const id in latestEyes) {
      const eyeData = latestEyes[id];
      const rigidBody = refs.current[id]?.current;
      if (!rigidBody) continue;

      let motion = motionRef.current[id];
      if (!motion) {
        motion = {
          phase: hashStringPhase(id),
          nextSaccadeAt: elapsed + 2,
          saccadeYaw: 0,
          saccadePitch: 0,
          renderedQuat: new Quaternion(),
          initialized: false,
        };
        motionRef.current[id] = motion;
      }

      const isAgent = isAIAgentId(id);
      const isSpeaking = currentSpeakerId === id;

      // Buoyant vertical hover bob so floating eyeballs feel weightless and alive.
      const bobAmplitude = isSpeaking ? 0.72 : isAgent ? 0.52 : 0.25;
      const bobSpeed = isSpeaking ? 2.1 : 1.45;
      const hoverY =
        EYE_Y_POSITION +
        Math.sin(elapsed * bobSpeed + motion.phase) * bobAmplitude;

      const rbTranslation = rigidBody.translation();
      scratchCurrentPosition.set(
        rbTranslation.x,
        rbTranslation.y,
        rbTranslation.z,
      );
      scratchTargetPosition.set(eyeData.position.x, hoverY, eyeData.position.z);
      if (scratchCurrentPosition.distanceTo(scratchTargetPosition) > 0.001) {
        rigidBody.setNextKinematicTranslation(scratchTargetPosition);
      }

      // Compute expressive gaze look point:
      // - AI agents that are settled glance toward whoever is speaking nearby,
      //   or toward a close human visitor, or perform natural curiosity saccades.
      // - While actively gliding fast, keep gaze focused along their planned heading.
      scratchEyePosition.set(eyeData.position.x, hoverY, eyeData.position.z);
      scratchLookPoint.copy(eyeData.lookAt);

      const speed = Math.hypot(eyeData.velocity.x, eyeData.velocity.z);
      if (isAgent && speed < MOVING_SPEED_THRESHOLD) {
        let socialOverride = false;

        // 1. Glance toward whoever is actively speaking within earshot.
        if (currentSpeakerId && currentSpeakerId !== id) {
          const speaker = latestEyes[currentSpeakerId];
          if (speaker && speaker.status !== "disappearing") {
            const dist = Math.hypot(
              speaker.position.x - eyeData.position.x,
              speaker.position.z - eyeData.position.z,
            );
            if (dist > 1 && dist <= SPEAKER_GLANCE_MAX_DIST) {
              scratchLookPoint.set(
                speaker.position.x,
                EYE_Y_POSITION,
                speaker.position.z,
              );
              socialOverride = true;
            }
          }
        }

        // 2. Otherwise glance curiously at a nearby human visitor (local or remote).
        if (!socialOverride && !isSpeaking) {
          let bestVisitorDist = VISITOR_GLANCE_MAX_DIST;
          let visitorX: number | null = null;
          let visitorZ: number | null = null;

          const localDist = Math.hypot(
            camera.position.x - eyeData.position.x,
            camera.position.z - eyeData.position.z,
          );
          if (localDist > 1 && localDist < bestVisitorDist) {
            bestVisitorDist = localDist;
            visitorX = camera.position.x;
            visitorZ = camera.position.z;
          }
          for (const otherId in latestEyes) {
            if (otherId === id || isAIAgentId(otherId)) continue;
            const other = latestEyes[otherId];
            if (!other || other.status === "disappearing") continue;
            const d = Math.hypot(
              other.position.x - eyeData.position.x,
              other.position.z - eyeData.position.z,
            );
            if (d > 1 && d < bestVisitorDist) {
              bestVisitorDist = d;
              visitorX = other.position.x;
              visitorZ = other.position.z;
            }
          }
          if (visitorX !== null && visitorZ !== null) {
            scratchLookPoint.set(visitorX, EYE_Y_POSITION, visitorZ);
            socialOverride = true;
          }
        }

        // 3. Natural biological curiosity saccades (glance-and-hold rhythm) when idle.
        if (!socialOverride) {
          if (elapsed >= motion.nextSaccadeAt) {
            motion.nextSaccadeAt = elapsed + 2.3 + Math.random() * 2.4;
            // Alternate between slight curious glances and returning near center.
            if (Math.random() < 0.32) {
              motion.saccadeYaw = 0;
              motion.saccadePitch = 0;
            } else {
              motion.saccadeYaw = (Math.random() - 0.5) * 0.62; // ±18°
              motion.saccadePitch = (Math.random() - 0.35) * 0.24; // -5°..+9°
            }
          }
          scratchLookDir.subVectors(eyeData.lookAt, eyeData.position);
          if (scratchLookDir.lengthSq() > 1e-4) {
            scratchLookDir.normalize();
            scratchLookDir.applyAxisAngle(UP, motion.saccadeYaw);
            scratchRightAxis.crossVectors(scratchLookDir, UP);
            if (scratchRightAxis.lengthSq() > 1e-4) {
              scratchRightAxis.normalize();
              scratchLookDir.applyAxisAngle(
                scratchRightAxis,
                motion.saccadePitch,
              );
            }
            scratchLookPoint
              .copy(scratchEyePosition)
              .addScaledVector(scratchLookDir, 18);
          }
        }
      }

      scratchMatrix.lookAt(scratchEyePosition, scratchLookPoint, UP);
      scratchTargetRotation.setFromRotationMatrix(scratchMatrix);

      // Subtle aerodynamic lean/bank into movement velocity so glides look alive.
      if (isAgent && speed > 0.4) {
        const forward = scratchLookDir
          .copy(LOCAL_FORWARD)
          .applyQuaternion(scratchTargetRotation);
        const right = scratchRightAxis
          .copy(LOCAL_RIGHT)
          .applyQuaternion(scratchTargetRotation);
        const fwdSpeed =
          eyeData.velocity.x * forward.x + eyeData.velocity.z * forward.z;
        const latSpeed =
          eyeData.velocity.x * right.x + eyeData.velocity.z * right.z;
        const leanPitch = Math.max(-0.1, Math.min(0.1, -fwdSpeed * 0.0055));
        const bankRoll = Math.max(-0.1, Math.min(0.1, -latSpeed * 0.006));
        if (Math.abs(leanPitch) > 0.002) {
          scratchTiltAxis.set(1, 0, 0);
          scratchTiltRotation.setFromAxisAngle(scratchTiltAxis, leanPitch);
          scratchTargetRotation.multiply(scratchTiltRotation);
        }
        if (Math.abs(bankRoll) > 0.002) {
          scratchTiltAxis.set(0, 0, 1);
          scratchTiltRotation.setFromAxisAngle(scratchTiltAxis, bankRoll);
          scratchTargetRotation.multiply(scratchTiltRotation);
        }
      }

      if (!motion.initialized) {
        motion.renderedQuat.copy(scratchTargetRotation);
        motion.initialized = true;
      } else {
        const slerpRate = isAgent ? 5.2 : 12;
        motion.renderedQuat.slerp(
          scratchTargetRotation,
          1 - Math.exp(-dt * slerpRate),
        );
      }

      rigidBody.setNextKinematicRotation(motion.renderedQuat);

      // Opacity is driven on the shader material, not the rigid body.
      if (eyeData.material.uniforms["uOpacity"].value !== eyeData.opacity) {
        eyeData.material.uniforms["uOpacity"].value = eyeData.opacity;
      }
      // The fade-in scale is applied to a mesh child inside Eye.
    }
  });

  return (
    <>
      {Object.values(managedEyes).map((eye: ManagedEye) => {
        const rigidBodyRef = refs.current[eye.id];
        // Render can run before the ref-creating effect; skip this frame's eye.
        if (!rigidBodyRef) return null;

        return (
          <Eye
            key={eye.id}
            eye={eye}
            rigidBodyRef={rigidBodyRef}
            isSpeaking={activeSpeakerId === eye.id}
          />
        );
      })}
    </>
  );
};
