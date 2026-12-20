import { Grid } from "@react-three/drei";
import { Canvas, useThree, useFrame } from "@react-three/fiber";
import { EffectComposer, Bloom } from "@react-three/postprocessing";
import { Physics } from "@react-three/rapier";
import React, { useMemo, useRef, useEffect } from "react";
import { DoubleSide, Vector3 } from "three";

import { AIAgentViews } from "@/components/AIAgentViews";
import { ServerDrivenBoxes } from "@/components/Box";
import { Eyes } from "@/components/Eyes";
import { GalleryEnvironment } from "@/components/GalleryEnvironment";
import { LocalPlayerEye } from "@/components/LocalPlayerEye";
import { StartOverlay } from "@/components/StartOverlay";
import { TouchControls } from "@/components/TouchControls";
import { WorldStatusBar } from "@/components/WorldStatusBar";
import {
  EYE_Y_POSITION,
  GROUND_Y_POSITION,
  PLAYER_ARENA_RADIUS,
} from "@/domain/sceneConstants";
import { useEventSource } from "@/hooks/useEventSource";
import { useEyePositionReporting } from "@/hooks/useEyePositionReporting";
import { SimulationTick } from "@/hooks/useSimulationTick";
import { getPlayerSpawnPosition } from "@/lib/eyeAppearance";
import { useAiControlStore } from "@/stores/aiControlStore";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEyesStore } from "@/stores/eyesStore";
import { useRawEyeEventStore } from "@/stores/rawEyeEventStore";

// Keyboard + touch movement state, keyed lowercase so WASD works regardless of
// Shift/CapsLock.
const useKeyboardControls = () => {
  const keys = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      keys.current[event.key.toLowerCase()] = true;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      keys.current[event.key.toLowerCase()] = false;
    };
    const onBlur = () => {
      keys.current = {};
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
  return keys;
};

// Scratch vectors reused every frame by the movement loop.
const scratchDirection = new Vector3();
const scratchRight = new Vector3();
const WORLD_UP = new Vector3(0, 1, 0);

const DRAG_YAW_SENSITIVITY = 0.0045;
const DRAG_YAW_STEP_CLAMP = 0.35;
const DRAG_YAW_SMOOTHING = 0.45;
const POV_GLIDE_OFFSET = 22;

const shortestAngleDiff = (from: number, to: number): number => {
  let diff = (to - from + Math.PI) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff - Math.PI;
};

const CanvasContent = ({
  myId,
  myName,
  keyboard,
}: {
  myId: string;
  myName: string;
  keyboard: React.RefObject<Record<string, boolean>>;
}) => {
  const { camera, gl } = useThree();
  useEyePositionReporting(myId, myName, camera);
  const isChatInputFocused = useCommunicationStore((s) => s.isChatInputFocused);

  const targetVelocity = useRef(new Vector3());
  const currentVelocity = useRef(new Vector3());
  const targetRotation = useRef(0);
  const currentRotationSpeed = useRef(0);
  const pendingDragYaw = useRef(0);
  const glideTargetRef = useRef<{ x: number; z: number; yaw: number } | null>(
    null,
  );

  const moveSpeed = 12.0;
  const rotationSpeedFactor = 0.5;
  const acceleration = 0.05;
  const dampingFactor = 0.9;
  const rotationDampingFactor = 0.85;
  const stopThreshold = 0.005;

  useEffect(() => {
    camera.position.y = EYE_Y_POSITION;
    camera.rotation.set(0, camera.rotation.y, 0, "YXZ");
  }, [camera]);

  // Smooth pointer-drag look directly on the WebGL canvas (mouse + touch),
  // ignoring HUD controls since overlays live outside the <canvas> element.
  useEffect(() => {
    const dom = gl.domElement;
    let activePointerId: number | null = null;
    let lastX = 0;

    const prevCursor = dom.style.cursor;
    const prevTouchAction = dom.style.touchAction;
    dom.style.cursor = "grab";
    dom.style.touchAction = "none";

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      activePointerId = event.pointerId;
      lastX = event.clientX;
      dom.setPointerCapture?.(event.pointerId);
      dom.style.cursor = "grabbing";
      glideTargetRef.current = null;
      useAiControlStore.getState().recordActivity();
    };

    const onPointerMove = (event: PointerEvent) => {
      if (activePointerId !== event.pointerId) return;
      const dx = event.clientX - lastX;
      lastX = event.clientX;
      if (dx === 0) return;
      const clamped = Math.max(
        -DRAG_YAW_STEP_CLAMP,
        Math.min(DRAG_YAW_STEP_CLAMP, dx * DRAG_YAW_SENSITIVITY),
      );
      pendingDragYaw.current += clamped;
      useAiControlStore.getState().recordActivity();
    };

    const endDrag = (event: PointerEvent) => {
      if (activePointerId !== event.pointerId) return;
      activePointerId = null;
      dom.style.cursor = "grab";
    };

    dom.addEventListener("pointerdown", onPointerDown);
    dom.addEventListener("pointermove", onPointerMove);
    dom.addEventListener("pointerup", endDrag);
    dom.addEventListener("pointercancel", endDrag);
    dom.addEventListener("lostpointercapture", endDrag);

    return () => {
      dom.removeEventListener("pointerdown", onPointerDown);
      dom.removeEventListener("pointermove", onPointerMove);
      dom.removeEventListener("pointerup", endDrag);
      dom.removeEventListener("pointercancel", endDrag);
      dom.removeEventListener("lostpointercapture", endDrag);
      dom.style.cursor = prevCursor;
      dom.style.touchAction = prevTouchAction;
    };
  }, [gl]);

  // Smooth click-to-glide camera navigation when a visitor clicks an agent POV card.
  useEffect(() => {
    const onGlide = (event: Event) => {
      const agentId = (event as CustomEvent<{ agentId?: string }>).detail
        ?.agentId;
      if (!agentId) return;
      const managed = useEyesStore.getState().managedEyes[agentId];
      const raw = useRawEyeEventStore.getState().eyes[agentId];
      const px = managed ? managed.position.x : raw?.p?.[0];
      const pz = managed ? managed.position.z : raw?.p?.[2];
      const lx = managed ? managed.lookAt.x : raw?.l?.[0];
      const lz = managed ? managed.lookAt.z : raw?.l?.[2];
      if (px === undefined || pz === undefined) return;

      let fx = (lx ?? 0) - px;
      let fz = (lz ?? -10) - pz;
      const len = Math.hypot(fx, fz);
      if (len > 1e-4) {
        fx /= len;
        fz /= len;
      } else {
        fx = 0;
        fz = -1;
      }

      let destX = px - fx * POV_GLIDE_OFFSET;
      let destZ = pz - fz * POV_GLIDE_OFFSET;
      const radial = Math.hypot(destX, destZ);
      if (radial > PLAYER_ARENA_RADIUS) {
        const scale = PLAYER_ARENA_RADIUS / radial;
        destX *= scale;
        destZ *= scale;
      }
      // Three.js camera looks down -Z by default; YXZ yaw facing (fx, 0, fz) is atan2(-fx, -fz).
      const targetYaw = Math.atan2(-fx, -fz);
      glideTargetRef.current = { x: destX, z: destZ, yaw: targetYaw };
      currentVelocity.current.set(0, 0, 0);
      currentRotationSpeed.current = 0;
      pendingDragYaw.current = 0;
    };
    window.addEventListener("planeo:glide", onGlide);
    return () => window.removeEventListener("planeo:glide", onGlide);
  }, []);

  useFrame((_, delta) => {
    const direction = scratchDirection;
    camera.getWorldDirection(direction);
    direction.y = 0;
    direction.normalize();

    const right = scratchRight.crossVectors(WORLD_UP, direction).normalize();

    targetVelocity.current.set(0, 0, 0);
    targetRotation.current = 0;

    let didInput = false;

    if (!isChatInputFocused) {
      if (keyboard.current["w"] || keyboard.current["arrowup"]) {
        targetVelocity.current.addScaledVector(direction, moveSpeed);
        didInput = true;
      }
      if (keyboard.current["s"] || keyboard.current["arrowdown"]) {
        targetVelocity.current.addScaledVector(direction, -moveSpeed);
        didInput = true;
      }
      if (keyboard.current["q"]) {
        targetVelocity.current.addScaledVector(right, moveSpeed);
        didInput = true;
      }
      if (keyboard.current["e"]) {
        targetVelocity.current.addScaledVector(right, -moveSpeed);
        didInput = true;
      }

      if (keyboard.current["a"] || keyboard.current["arrowleft"]) {
        targetRotation.current += rotationSpeedFactor;
        didInput = true;
      }
      if (keyboard.current["d"] || keyboard.current["arrowright"]) {
        targetRotation.current -= rotationSpeedFactor;
        didInput = true;
      }
    }

    if (didInput) {
      glideTargetRef.current = null;
      useAiControlStore.getState().recordActivity();
    }

    currentVelocity.current.lerp(targetVelocity.current, acceleration);

    if (!didInput) {
      currentVelocity.current.multiplyScalar(dampingFactor);
      if (currentVelocity.current.lengthSq() < stopThreshold * stopThreshold) {
        currentVelocity.current.set(0, 0, 0);
      }
    }

    currentRotationSpeed.current =
      currentRotationSpeed.current * (1 - rotationDampingFactor) +
      targetRotation.current * rotationDampingFactor;
    if (
      Math.abs(currentRotationSpeed.current) < stopThreshold &&
      targetRotation.current === 0
    ) {
      currentRotationSpeed.current = 0;
    }

    const clampedDelta = Math.min(delta, 0.1);

    if (currentVelocity.current.lengthSq() > 0) {
      camera.position.addScaledVector(currentVelocity.current, clampedDelta);
      const radialDist = Math.hypot(camera.position.x, camera.position.z);
      if (radialDist > PLAYER_ARENA_RADIUS) {
        const scale = PLAYER_ARENA_RADIUS / radialDist;
        camera.position.x *= scale;
        camera.position.z *= scale;
      }
    }

    if (Math.abs(currentRotationSpeed.current) > 0) {
      camera.rotation.y += currentRotationSpeed.current * clampedDelta;
      camera.rotation.x = 0;
      camera.rotation.z = 0;
    }

    if (Math.abs(pendingDragYaw.current) > 0.0005) {
      const step = pendingDragYaw.current * DRAG_YAW_SMOOTHING;
      camera.rotation.y += step;
      camera.rotation.x = 0;
      camera.rotation.z = 0;
      pendingDragYaw.current -= step;
    } else if (pendingDragYaw.current !== 0) {
      camera.rotation.y += pendingDragYaw.current;
      camera.rotation.x = 0;
      camera.rotation.z = 0;
      pendingDragYaw.current = 0;
    }

    if (glideTargetRef.current) {
      const target = glideTargetRef.current;
      const alpha = 1 - Math.exp(-clampedDelta * 6.5);
      camera.position.x += (target.x - camera.position.x) * alpha;
      camera.position.z += (target.z - camera.position.z) * alpha;
      const angleDelta = shortestAngleDiff(camera.rotation.y, target.yaw);
      camera.rotation.y += angleDelta * alpha;
      camera.rotation.x = 0;
      camera.rotation.z = 0;
      if (
        Math.hypot(target.x - camera.position.x, target.z - camera.position.z) <
          0.35 &&
        Math.abs(angleDelta) < 0.015
      ) {
        camera.position.x = target.x;
        camera.position.z = target.z;
        camera.rotation.y = target.yaw;
        glideTargetRef.current = null;
      }
    }

    if (camera.position.y !== EYE_Y_POSITION) {
      camera.position.y = EYE_Y_POSITION;
    }
  });

  return (
    <>
      <EffectComposer>
        <Bloom
          luminanceThreshold={0.05}
          luminanceSmoothing={0.2}
          intensity={0.5}
        />
      </EffectComposer>
      <group>
        <ambientLight intensity={0.08} />
        <GalleryEnvironment />
        <Eyes />
        <directionalLight
          position={[100, 100, 100]}
          intensity={6}
          color={"#fffbe6"}
          castShadow
          /* 2048 is plenty for this scene's entity count; the shadow camera
             spans ±1000, so only raise this if shadows visibly pixelate. */
          shadow-mapSize-width={2048}
          shadow-mapSize-height={2048}
          shadow-bias={-0.001}
          shadow-camera-near={1}
          shadow-camera-far={2000}
          shadow-camera-left={-1000}
          shadow-camera-right={1000}
          shadow-camera-top={1000}
          shadow-camera-bottom={-1000}
          target-position={[0, 0, 0]}
        />
      </group>
      <Grid
        position={[0, GROUND_Y_POSITION + 0.01, 0]}
        args={[2, 2]}
        cellSize={10}
        cellThickness={1}
        cellColor={"#16a34a"}
        sectionSize={100}
        sectionThickness={1.6}
        sectionColor={"#4ade80"}
        fadeDistance={1200}
        fadeStrength={1.2}
        followCamera={false}
        side={DoubleSide}
        infiniteGrid
      />
    </>
  );
};

interface SceneErrorBoundaryState {
  hasError: boolean;
}

class SceneErrorBoundary extends React.Component<
  { children: React.ReactNode },
  SceneErrorBoundaryState
> {
  override state: SceneErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): SceneErrorBoundaryState {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="scene-fallback" role="alert">
          <div className="scene-fallback-card">
            <h1>3D View Unavailable</h1>
            <p>
              WebGL could not initialize in this browser context. You can still
              open chat to talk with Orion, Nova, and Vega, or reload to try
              again.
            </p>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const Scene = ({
  myId,
  myName,
  savedName,
  isStarted,
  onStart,
}: {
  myId: string;
  myName: string;
  savedName: string;
  isStarted: boolean;
  onStart: (chosenName: string) => void;
}) => {
  const keyboard = useKeyboardControls();
  const spawnPosition = useMemo(() => getPlayerSpawnPosition(myId), [myId]);

  useEventSource(myId, isStarted);

  if (!isStarted) {
    return (
      <StartOverlay
        initialName={savedName}
        placeholderId={myId}
        onStart={onStart}
      />
    );
  }

  return (
    <>
      <AIAgentViews myId={myId} />
      <WorldStatusBar myId={myId} />
      <TouchControls keysRef={keyboard} />
      <SceneErrorBoundary>
        <Canvas
          aria-label="Planeo shared 3D world canvas"
          gl={{ preserveDrawingBuffer: true }}
          camera={{ position: spawnPosition, near: 1, far: 2500, fov: 75 }}
          style={{ width: "100%", height: "100%" }}
          shadows
        >
          <color attach="background" args={["#020806"]} />
          <fog attach="fog" args={["#020806", 150, 560]} />
          <Physics>
            <SimulationTick myId={myId} />
            <LocalPlayerEye myId={myId} displayName={myName} />
            <CanvasContent myId={myId} myName={myName} keyboard={keyboard} />
            <ServerDrivenBoxes myId={myId} />
          </Physics>
        </Canvas>
      </SceneErrorBoundary>
    </>
  );
};

export default Scene;
