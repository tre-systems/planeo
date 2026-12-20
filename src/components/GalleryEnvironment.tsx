import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";

import { CENTRAL_PLINTH_RADIUS, findPlinthBox } from "@/domain/landmarks";
import { ARENA_RADIUS, GROUND_Y_POSITION } from "@/domain/sceneConstants";
import { useBoxStore } from "@/stores/boxStore";

const DEFAULT_PLINTH_COLOR = new THREE.Color("#4ade80");
const TARGET_PLINTH_COLOR = new THREE.Color("#4ade80");
const OBSIDIAN_COLOR = "#091114";

// Deterministic PRNG for the ambient overhead star canopy so every client sees
// the exact same subtle sky without per-mount jitter.
const createStarPositions = (count: number): Float32Array => {
  const positions = new Float32Array(count * 3);
  let seed = 0x51a7_2026;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < count; i++) {
    const angle = nextRand() * Math.PI * 2;
    const radius = 170 + nextRand() * 290;
    const height = 22 + nextRand() * 190;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = height;
    positions[i * 3 + 2] = Math.sin(angle) * radius;
  }
  return positions;
};

// Glowing Central Plinth at (0, GROUND_Y_POSITION, 0). Reacts in real time
// whenever any synced art cube is pushed onto the stage by illuminating in
// that cube's accent color and pulsing its showcase rings.
const CentralPlinth = () => {
  const outerRingMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const innerRingMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const beaconMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const currentColorRef = useRef(DEFAULT_PLINTH_COLOR.clone());

  useFrame(({ clock }, delta) => {
    const boxesMap = useBoxStore.getState().boxes;
    const candidates: Array<{
      id: string;
      color: string;
      x: number;
      z: number;
    }> = [];
    for (const box of boxesMap.values()) {
      candidates.push({
        id: box.id,
        color: box.c,
        x: box.currentP.x,
        z: box.currentP.z,
      });
    }
    const staged = findPlinthBox(candidates);
    if (staged) {
      TARGET_PLINTH_COLOR.set(staged.color);
    } else {
      TARGET_PLINTH_COLOR.copy(DEFAULT_PLINTH_COLOR);
    }
    currentColorRef.current.lerp(TARGET_PLINTH_COLOR, Math.min(1, delta * 3.5));

    const t = clock.getElapsedTime();
    const pulse = staged
      ? 0.65 + 0.35 * Math.sin(t * 3.2)
      : 0.42 + 0.14 * Math.sin(t * 1.4);

    if (outerRingMatRef.current) {
      outerRingMatRef.current.color.copy(currentColorRef.current);
      outerRingMatRef.current.opacity = staged ? 0.92 : 0.62;
    }
    if (innerRingMatRef.current) {
      innerRingMatRef.current.color.copy(currentColorRef.current);
      innerRingMatRef.current.opacity = pulse;
    }
    if (beaconMatRef.current) {
      beaconMatRef.current.color.copy(currentColorRef.current);
      beaconMatRef.current.opacity = staged ? 0.13 + 0.06 * pulse : 0;
      beaconMatRef.current.visible = Boolean(staged);
    }
  });

  return (
    <group position={[0, GROUND_Y_POSITION + 0.08, 0]}>
      {/* Dark architectural floor disc */}
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[CENTRAL_PLINTH_RADIUS - 0.5, 48]} />
        <meshStandardMaterial
          color="#050d0a"
          roughness={0.65}
          metalness={0.3}
          transparent
          opacity={0.78}
        />
      </mesh>
      {/* Crisp glowing outer stage ring */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]}>
        <ringGeometry
          args={[CENTRAL_PLINTH_RADIUS - 0.85, CENTRAL_PLINTH_RADIUS, 64]}
        />
        <meshBasicMaterial
          ref={outerRingMatRef}
          color="#4ade80"
          transparent
          opacity={0.65}
          side={THREE.DoubleSide}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
      {/* Inner pulsing accent ring */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]}>
        <ringGeometry
          args={[
            CENTRAL_PLINTH_RADIUS * 0.56,
            CENTRAL_PLINTH_RADIUS * 0.59,
            48,
          ]}
        />
        <meshBasicMaterial
          ref={innerRingMatRef}
          color="#4ade80"
          transparent
          opacity={0.45}
          side={THREE.DoubleSide}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
      {/* Translucent vertical light column when a cube is showcased */}
      <mesh position={[0, 14, 0]}>
        <cylinderGeometry
          args={[
            CENTRAL_PLINTH_RADIUS * 0.82,
            CENTRAL_PLINTH_RADIUS * 0.94,
            28,
            32,
            1,
            true,
          ]}
        />
        <meshBasicMaterial
          ref={beaconMatRef}
          color="#4ade80"
          transparent
          opacity={0.03}
          side={THREE.DoubleSide}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
};

// North Obelisk (0, -96): tall obsidian monolith crowned with a floating cyan diamond.
const NorthObelisk = () => {
  const crownRef = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (!crownRef.current) return;
    const t = clock.getElapsedTime();
    crownRef.current.rotation.y = t * 0.55;
    crownRef.current.position.y = 44 + Math.sin(t * 1.6) * 1.4;
  });

  return (
    <group position={[0, GROUND_Y_POSITION, -96]}>
      {/* Base plinth */}
      <mesh position={[0, 1.5, 0]}>
        <cylinderGeometry args={[8, 10, 3, 6]} />
        <meshStandardMaterial
          color={OBSIDIAN_COLOR}
          roughness={0.45}
          metalness={0.5}
        />
      </mesh>
      {/* Main monolith shaft */}
      <mesh position={[0, 20, 0]}>
        <boxGeometry args={[5.5, 36, 5.5]} />
        <meshStandardMaterial
          color={OBSIDIAN_COLOR}
          roughness={0.35}
          metalness={0.6}
        />
      </mesh>
      {/* Vertical cyan neon spine strips */}
      <mesh position={[0, 20, 2.85]}>
        <boxGeometry args={[0.7, 32, 0.25]} />
        <meshBasicMaterial color="#38bdf8" toneMapped={false} />
      </mesh>
      <mesh position={[0, 20, -2.85]}>
        <boxGeometry args={[0.7, 32, 0.25]} />
        <meshBasicMaterial color="#38bdf8" toneMapped={false} />
      </mesh>
      {/* Floating rotating cyan diamond crown */}
      <mesh ref={crownRef} position={[0, 44, 0]}>
        <octahedronGeometry args={[3.8, 0]} />
        <meshBasicMaterial color="#38bdf8" toneMapped={false} />
      </mesh>
    </group>
  );
};

// East Archway (96, 0): grand sculptural violet neon portal facing the gallery center.
const EastArchway = () => (
  <group position={[96, GROUND_Y_POSITION, 0]} rotation={[0, -Math.PI / 2, 0]}>
    {/* Left and right obsidian columns */}
    <mesh position={[-12, 16, 0]}>
      <boxGeometry args={[4, 32, 4]} />
      <meshStandardMaterial
        color={OBSIDIAN_COLOR}
        roughness={0.4}
        metalness={0.55}
      />
    </mesh>
    <mesh position={[12, 16, 0]}>
      <boxGeometry args={[4, 32, 4]} />
      <meshStandardMaterial
        color={OBSIDIAN_COLOR}
        roughness={0.4}
        metalness={0.55}
      />
    </mesh>
    {/* Top lintel beam */}
    <mesh position={[0, 33.5, 0]}>
      <boxGeometry args={[30, 3.6, 4.6]} />
      <meshStandardMaterial
        color={OBSIDIAN_COLOR}
        roughness={0.4}
        metalness={0.55}
      />
    </mesh>
    {/* Inner glowing violet arch frame */}
    <mesh position={[-9.8, 16, 0]}>
      <boxGeometry args={[0.6, 30, 0.8]} />
      <meshBasicMaterial color="#c084fc" toneMapped={false} />
    </mesh>
    <mesh position={[9.8, 16, 0]}>
      <boxGeometry args={[0.6, 30, 0.8]} />
      <meshBasicMaterial color="#c084fc" toneMapped={false} />
    </mesh>
    <mesh position={[0, 31.4, 0]}>
      <boxGeometry args={[20.2, 0.7, 0.9]} />
      <meshBasicMaterial color="#c084fc" toneMapped={false} />
    </mesh>
    {/* Floor threshold bar */}
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.12, 0]}>
      <planeGeometry args={[20, 1.4]} />
      <meshBasicMaterial
        color="#c084fc"
        transparent
        opacity={0.5}
        toneMapped={false}
        depthWrite={false}
      />
    </mesh>
  </group>
);

// West Spire (-96, 0): tapered obsidian pedestal topped by a rotating amber beacon & halo.
const WestSpire = () => {
  const beaconRef = useRef<THREE.Mesh>(null);
  const ringRef = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (beaconRef.current) {
      beaconRef.current.rotation.y = -t * 0.7;
      beaconRef.current.rotation.x = t * 0.35;
      beaconRef.current.position.y = 26 + Math.sin(t * 1.9) * 1.6;
    }
    if (ringRef.current) {
      ringRef.current.rotation.z = t * 0.4;
      ringRef.current.rotation.x = Math.PI / 2 + Math.sin(t * 0.8) * 0.25;
    }
  });

  return (
    <group position={[-96, GROUND_Y_POSITION, 0]}>
      <mesh position={[0, 9, 0]}>
        <cylinderGeometry args={[2.4, 7.5, 18, 8]} />
        <meshStandardMaterial
          color={OBSIDIAN_COLOR}
          roughness={0.4}
          metalness={0.6}
        />
      </mesh>
      <mesh ref={beaconRef} position={[0, 26, 0]}>
        <icosahedronGeometry args={[4.2, 0]} />
        <meshBasicMaterial color="#fbbf24" wireframe toneMapped={false} />
      </mesh>
      <mesh ref={ringRef} position={[0, 26, 0]}>
        <torusGeometry args={[7.4, 0.28, 12, 48]} />
        <meshBasicMaterial color="#fbbf24" toneMapped={false} />
      </mesh>
    </group>
  );
};

// South Pillars (0, 96): twin emerald sentinel columns framing the visitor entry side.
const SouthPillars = () => (
  <group position={[0, GROUND_Y_POSITION, 96]}>
    {[-26, 26].map((xOffset) => (
      <group key={xOffset} position={[xOffset, 0, 0]}>
        <mesh position={[0, 12, 0]}>
          <cylinderGeometry args={[2.2, 3.2, 24, 8]} />
          <meshStandardMaterial
            color={OBSIDIAN_COLOR}
            roughness={0.45}
            metalness={0.5}
          />
        </mesh>
        <mesh position={[0, 12, -2.5]}>
          <boxGeometry args={[0.55, 20, 0.3]} />
          <meshBasicMaterial color="#6ee7b7" toneMapped={false} />
        </mesh>
        <mesh position={[0, 25, 0]}>
          <sphereGeometry args={[1.6, 16, 16]} />
          <meshBasicMaterial color="#6ee7b7" toneMapped={false} />
        </mesh>
      </group>
    ))}
  </group>
);

// Circular neon pavilion boundary ring at ARENA_RADIUS (120) with 12 compass ticks.
const ArenaPerimeterRing = () => {
  const ticks = useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const angle = (idx / 12) * Math.PI * 2;
        const isCardinal = idx % 3 === 0;
        return {
          angle,
          x: Math.cos(angle) * (ARENA_RADIUS - (isCardinal ? 3.5 : 2)),
          z: Math.sin(angle) * (ARENA_RADIUS - (isCardinal ? 3.5 : 2)),
          length: isCardinal ? 7 : 4,
          width: isCardinal ? 0.9 : 0.45,
        };
      }),
    [],
  );

  return (
    <group position={[0, GROUND_Y_POSITION + 0.08, 0]}>
      {/* Main glowing perimeter ring */}
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[ARENA_RADIUS - 0.65, ARENA_RADIUS + 0.65, 96]} />
        <meshBasicMaterial
          color="#22c55e"
          transparent
          opacity={0.72}
          side={THREE.DoubleSide}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
      {/* Subtle outer aura halo */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]}>
        <ringGeometry args={[ARENA_RADIUS + 0.65, ARENA_RADIUS + 5.5, 96]} />
        <meshBasicMaterial
          color="#16a34a"
          transparent
          opacity={0.14}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      {/* Compass ticks */}
      {ticks.map((tick) => (
        <mesh
          key={tick.angle}
          position={[tick.x, 0.02, tick.z]}
          rotation={[-Math.PI / 2, 0, -tick.angle]}
        >
          <planeGeometry args={[tick.length, tick.width]} />
          <meshBasicMaterial
            color="#4ade80"
            transparent
            opacity={0.65}
            toneMapped={false}
            depthWrite={false}
          />
        </mesh>
      ))}
    </group>
  );
};

// Dim overhead starfield canopy giving the gallery sky depth without visual clutter.
const StarfieldCanopy = () => {
  const starGeo = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.BufferAttribute(createStarPositions(260), 3),
    );
    return geo;
  }, []);

  return (
    <points geometry={starGeo} frustumCulled={false}>
      <pointsMaterial
        color="#a7f3d0"
        size={1.6}
        sizeAttenuation
        transparent
        opacity={0.42}
        depthWrite={false}
      />
    </points>
  );
};

export const GalleryEnvironment = () => (
  <group name="gallery-environment">
    <StarfieldCanopy />
    <ArenaPerimeterRing />
    <CentralPlinth />
    <NorthObelisk />
    <EastArchway />
    <WestSpire />
    <SouthPillars />
  </group>
);
