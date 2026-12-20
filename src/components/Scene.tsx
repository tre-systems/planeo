import { Grid } from "@react-three/drei";
import { Canvas, useThree, useFrame } from "@react-three/fiber";
import { EffectComposer, Bloom } from "@react-three/postprocessing";
import { Physics } from "@react-three/rapier";
import React, { useMemo, useRef, useEffect } from "react";
import { DoubleSide, Vector3 } from "three";

import { AIAgentViews } from "@/components/AIAgentViews";
import { ServerDrivenBoxes } from "@/components/Box";
import { Eyes } from "@/components/Eyes";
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

const CanvasContent = ({
  myId,
  myName,
  keyboard,
}: {
  myId: string;
  myName: string;
  keyboard: React.RefObject<Record<string, boolean>>;
}) => {
  const { camera } = useThree();
  useEyePositionReporting(myId, myName, camera);
  const isChatInputFocused = useCommunicationStore((s) => s.isChatInputFocused);

  const targetVelocity = useRef(new Vector3());
  const currentVelocity = useRef(new Vector3());
  const targetRotation = useRef(0);
  const currentRotationSpeed = useRef(0);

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
          <color attach="background" args={["#000"]} />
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
