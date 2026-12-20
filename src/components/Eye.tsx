import { Text, Billboard } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import {
  RigidBody,
  BallCollider,
  type RapierRigidBody,
} from "@react-three/rapier";
import React, { useRef } from "react";

import { EYE_RADIUS } from "@/domain/sceneConstants";
import { getEyeLabelColor } from "@/lib/eyeAppearance";
import { ManagedEye } from "@/stores/eyesStore";

import type { Mesh, MeshBasicMaterial } from "three";

const SpeakingHalo = ({ color }: { color: string }) => {
  const outerRingRef = useRef<Mesh>(null);
  const outerMatRef = useRef<MeshBasicMaterial>(null);
  const innerMatRef = useRef<MeshBasicMaterial>(null);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const pulse = (Math.sin(t * 5.2) + 1) * 0.5;
    if (outerRingRef.current) {
      const s = 1 + pulse * 0.16;
      outerRingRef.current.scale.set(s, s, 1);
    }
    if (outerMatRef.current) {
      outerMatRef.current.opacity = 0.25 + (1 - pulse) * 0.45;
    }
    if (innerMatRef.current) {
      innerMatRef.current.opacity = 0.55 + pulse * 0.35;
    }
  });

  return (
    <Billboard>
      <mesh>
        <ringGeometry args={[EYE_RADIUS * 1.12, EYE_RADIUS * 1.24, 48]} />
        <meshBasicMaterial
          ref={innerMatRef}
          color={color}
          transparent
          opacity={0.75}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
      <mesh ref={outerRingRef}>
        <ringGeometry args={[EYE_RADIUS * 1.3, EYE_RADIUS * 1.46, 48]} />
        <meshBasicMaterial
          ref={outerMatRef}
          color={color}
          transparent
          opacity={0.45}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
    </Billboard>
  );
};

interface EyeProps {
  eye: ManagedEye;
  rigidBodyRef: React.RefObject<RapierRigidBody | null>;
  isSpeaking?: boolean;
}

export const Eye = ({ eye, rigidBodyRef, isSpeaking = false }: EyeProps) => {
  const labelColor = getEyeLabelColor(eye.id);
  return (
    <RigidBody
      ref={rigidBodyRef}
      colliders={false}
      type="kinematicPosition"
      position={eye.position}
    >
      <BallCollider args={[EYE_RADIUS]} />
      {/* The fade-in scale lives on the visual mesh, not the kinematic
          RigidBody (which has no scale) or the collider (scaling it would
          change physics). It animates INITIAL_SCALE -> 1 and settles at 1. */}
      <group scale={eye.scale}>
        <mesh rotation={[0, Math.PI, 0]}>
          <sphereGeometry args={[EYE_RADIUS, 32, 32]} />
          <primitive object={eye.material} attach="material" />
        </mesh>
        {isSpeaking && <SpeakingHalo color={labelColor} />}
      </group>
      {eye.name && (
        <Billboard position={[0, EYE_RADIUS * 1.55, 0]}>
          <Text
            fontSize={isSpeaking ? 1.85 : 1.5}
            color={labelColor}
            anchorX="center"
            anchorY="middle"
          >
            {eye.name}
          </Text>
        </Billboard>
      )}
    </RigidBody>
  );
};
