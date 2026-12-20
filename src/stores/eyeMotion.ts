// Pure 60 FPS locomotion and spherical gaze helpers for managed eyeballs.
// Used by eyesStore.updateEyeAnimations so both Host and Viewer clients render
// silky cruise-damped glides and arc-safe 180° turns with zero extra network traffic.
import { Vector3 } from "three";

import { EYE_Y_POSITION } from "@/domain/sceneConstants";

export const AGENT_MAX_CRUISE_SPEED = 18; // world units / sec
export const AGENT_ARRIVAL_RADIUS = 18; // smooth ease-in-out decel zone
export const AGENT_ACCEL_RATE = 4.5; // velocity responsiveness (1/s)
export const AGENT_MAX_TURN_RAD_PER_SEC = 2.6; // ~150 deg/sec max gaze turn
export const AGENT_GAZE_RESPONSE = 4.2; // angular easing rate (1/s)
export const HUMAN_POS_RESPONSE = 10; // crisp tracking for remote humans
export const HUMAN_GAZE_RESPONSE = 9;
export const GAZE_PROJECTION_DIST = 18;

const WORLD_UP = new Vector3(0, 1, 0);
const scratchToTarget = new Vector3();
const scratchDesiredVel = new Vector3();
const scratchCurDir = new Vector3();
const scratchTgtDir = new Vector3();
const scratchAxis = new Vector3();

// Smoothly advances `position` toward `targetPosition` on the XZ plane,
// updating `velocity` in place so downstream visuals (banking tilt, hover) can
// react to acceleration and speed naturally.
export const stepEyePosition = (
  position: Vector3,
  targetPosition: Vector3,
  velocity: Vector3,
  delta: number,
  isAgent: boolean,
): void => {
  const dt = Math.min(Math.max(delta, 0), 0.1);
  if (dt <= 0) return;

  scratchToTarget.set(
    targetPosition.x - position.x,
    0,
    targetPosition.z - position.z,
  );
  const dist = scratchToTarget.length();

  if (dist < 0.05) {
    position.set(targetPosition.x, EYE_Y_POSITION, targetPosition.z);
    velocity.multiplyScalar(Math.exp(-dt * 12));
    if (velocity.lengthSq() < 0.001) velocity.set(0, 0, 0);
    return;
  }

  if (isAgent) {
    const speedScale = Math.min(1, dist / AGENT_ARRIVAL_RADIUS);
    // Keep a gentle minimum crawl floor so the final half-unit settles crisply.
    const desiredSpeed = Math.max(1.2, AGENT_MAX_CRUISE_SPEED * speedScale);
    scratchDesiredVel.copy(scratchToTarget).multiplyScalar(desiredSpeed / dist);
    const accelAlpha = 1 - Math.exp(-dt * AGENT_ACCEL_RATE);
    velocity.lerp(scratchDesiredVel, accelAlpha);

    const stepDist = velocity.length() * dt;
    if (stepDist >= dist) {
      position.set(targetPosition.x, EYE_Y_POSITION, targetPosition.z);
      velocity.set(0, 0, 0);
    } else {
      position.x += velocity.x * dt;
      position.y = EYE_Y_POSITION;
      position.z += velocity.z * dt;
    }
  } else {
    const prevX = position.x;
    const prevZ = position.z;
    const alpha = 1 - Math.exp(-dt * HUMAN_POS_RESPONSE);
    position.x += scratchToTarget.x * alpha;
    position.y = EYE_Y_POSITION;
    position.z += scratchToTarget.z * alpha;
    velocity.set((position.x - prevX) / dt, 0, (position.z - prevZ) / dt);
  }
};

// Smoothly rotates `lookAt` toward the desired direction along a spherical arc
// (great-circle rotation with horizontal fallback on exact 180° turns), so wide
// turns never cut through the eyeball's center or cause sudden flips.
export const stepSphericalGaze = (
  position: Vector3,
  lookAt: Vector3,
  desiredDirection: Vector3,
  delta: number,
  isAgent: boolean,
): void => {
  const dt = Math.min(Math.max(delta, 0), 0.1);
  if (dt <= 0) return;

  scratchCurDir.subVectors(lookAt, position);
  if (scratchCurDir.lengthSq() < 1e-6) {
    scratchCurDir.set(0, 0, -1);
  } else {
    scratchCurDir.normalize();
  }

  scratchTgtDir.copy(desiredDirection);
  if (scratchTgtDir.lengthSq() < 1e-6) return;
  scratchTgtDir.normalize();

  const angle = scratchCurDir.angleTo(scratchTgtDir);
  if (angle < 0.002) {
    lookAt.copy(position).addScaledVector(scratchTgtDir, GAZE_PROJECTION_DIST);
    return;
  }

  scratchAxis.crossVectors(scratchCurDir, scratchTgtDir);
  if (scratchAxis.lengthSq() < 1e-6) {
    // Antiparallel (exact 180° reversal): turn cleanly around vertical Y axis.
    scratchAxis.copy(WORLD_UP);
  } else {
    scratchAxis.normalize();
  }

  const response = isAgent ? AGENT_GAZE_RESPONSE : HUMAN_GAZE_RESPONSE;
  const smoothStep = angle * (1 - Math.exp(-dt * response));
  const maxStep = isAgent ? AGENT_MAX_TURN_RAD_PER_SEC * dt : Math.PI * dt * 2;
  const stepAngle = Math.min(
    angle,
    Math.min(maxStep, Math.max(smoothStep, 0.001)),
  );

  scratchCurDir.applyAxisAngle(scratchAxis, stepAngle).normalize();
  lookAt.copy(position).addScaledVector(scratchCurDir, GAZE_PROJECTION_DIST);
};
