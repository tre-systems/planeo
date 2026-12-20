import { Text, Billboard } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BallCollider,
  RigidBody,
  type RapierRigidBody,
} from "@react-three/rapier";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Group,
  Matrix4,
  Quaternion,
  Texture,
  TextureLoader,
  Vector3,
} from "three";

import {
  EYE_RADIUS,
  EYE_Y_POSITION,
  LOCAL_AVATAR_LAYER,
} from "@/domain/sceneConstants";
import { getEyeIrisTint, getEyeLabelColor } from "@/lib/eyeAppearance";
import { createEyeShaderMaterial, EYE_TEXTURE_PATH } from "@/lib/eyeMaterial";
import { log } from "@/lib/log";

const UP = new Vector3(0, 1, 0);
const scratchDir = new Vector3();
const scratchPos = new Vector3();
const scratchLook = new Vector3();
const scratchMatrix = new Matrix4();
const scratchQuat = new Quaternion();

interface LocalPlayerEyeProps {
  myId: string;
  displayName: string;
}

// Local avatar for the active player (Host or Viewer):
// - Provides a kinematic BallCollider so the Host can physically bump dynamic
//   cubes just like Viewers do.
// - Renders the player's eyeball mesh + label strictly on LOCAL_AVATAR_LAYER
//   (layer 1): invisible to the player's own first-person camera (layer 0),
//   while enabled on Orion & Nova's POV cameras so the AI agents can see the
//   Host user even in a solo session.
export const LocalPlayerEye = ({ myId, displayName }: LocalPlayerEyeProps) => {
  const { camera } = useThree();
  const rigidBodyRef = useRef<RapierRigidBody | null>(null);
  const avatarGroupRef = useRef<Group | null>(null);
  const [eyeTexture, setEyeTexture] = useState<Texture | null>(null);

  useEffect(() => {
    const loader = new TextureLoader();
    loader.load(
      EYE_TEXTURE_PATH,
      (texture) => setEyeTexture(texture),
      undefined,
      (error) =>
        log.error("eyes", "Failed to load local avatar eye texture", {
          error: String(error),
        }),
    );
  }, []);

  const material = useMemo(() => {
    if (!eyeTexture) return null;
    return createEyeShaderMaterial(eyeTexture, getEyeIrisTint(myId), 1.0);
  }, [eyeTexture, myId]);

  useEffect(() => {
    return () => {
      material?.dispose();
    };
  }, [material]);

  const labelColor = useMemo(() => getEyeLabelColor(myId), [myId]);

  useFrame(() => {
    // Keep every mesh (including asynchronously loaded troika Text children)
    // pinned exclusively to LOCAL_AVATAR_LAYER so layer-0 first-person view
    // never renders the inside of our own eyeball.
    const group = avatarGroupRef.current;
    if (group) {
      group.traverse((obj) => {
        if (obj.layers.mask !== 1 << LOCAL_AVATAR_LAYER) {
          obj.layers.set(LOCAL_AVATAR_LAYER);
        }
      });
    }

    const rb = rigidBodyRef.current;
    if (!rb) return;

    scratchPos.set(camera.position.x, EYE_Y_POSITION, camera.position.z);
    rb.setNextKinematicTranslation(scratchPos);

    camera.getWorldDirection(scratchDir);
    scratchDir.y = 0;
    if (scratchDir.lengthSq() > 1e-6) {
      scratchDir.normalize();
      scratchLook.copy(scratchPos).addScaledVector(scratchDir, 10);
      scratchMatrix.lookAt(scratchPos, scratchLook, UP);
      scratchQuat.setFromRotationMatrix(scratchMatrix);
      rb.setNextKinematicRotation(scratchQuat);
    }
  });

  return (
    <RigidBody
      ref={rigidBodyRef}
      colliders={false}
      type="kinematicPosition"
      position={[camera.position.x, EYE_Y_POSITION, camera.position.z]}
    >
      <BallCollider args={[EYE_RADIUS]} />
      {material && (
        <group
          ref={avatarGroupRef}
          name="local-player-eye"
          userData={{ localAvatar: true, playerId: myId }}
        >
          <mesh rotation={[0, Math.PI, 0]} layers={LOCAL_AVATAR_LAYER}>
            <sphereGeometry args={[EYE_RADIUS, 32, 32]} />
            <primitive object={material} attach="material" />
          </mesh>
          <Billboard position={[0, EYE_RADIUS * 1.5, 0]}>
            <Text
              fontSize={1.5}
              color={labelColor}
              anchorX="center"
              anchorY="middle"
            >
              {displayName}
            </Text>
          </Billboard>
        </group>
      )}
    </RigidBody>
  );
};
