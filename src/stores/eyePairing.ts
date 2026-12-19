// Pure proximity-based conversation pairing extracted from eyesStore.syncEyes.
// Given a snapshot of active eyes, returns the updated conversationalTargetId
// per eye id: drops partners that vanished, are disappearing, or drifted past
// `threshold`, and pairs free eyes with the nearest-order available partner
// strictly closer than `threshold`.
export interface EyePairingCandidate {
  id: string;
  position: { x: number; y: number; z: number };
  status: "appearing" | "visible" | "disappearing";
  conversationalTargetId?: string | undefined;
}

const distance3 = (
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export const computeConversationTargets = (
  eyes: Record<string, EyePairingCandidate>,
  myId: string,
  threshold: number,
): Record<string, string | undefined> => {
  const result: Record<string, string | undefined> = {};
  const eyeIds = Object.keys(eyes).filter((id) => id !== myId);

  for (const id of eyeIds) {
    result[id] = eyes[id]?.conversationalTargetId;
  }

  for (let i = 0; i < eyeIds.length; i++) {
    const id1 = eyeIds[i];
    const eye1 = eyes[id1];
    if (!eye1 || eye1.status === "disappearing") continue;

    const currentTargetId = result[id1];
    if (currentTargetId) {
      const targetEye = eyes[currentTargetId];
      if (
        !targetEye ||
        targetEye.status === "disappearing" ||
        distance3(eye1.position, targetEye.position) > threshold
      ) {
        result[id1] = undefined;
      }
    }

    if (!result[id1]) {
      for (let j = 0; j < eyeIds.length; j++) {
        if (i === j) continue;
        const id2 = eyeIds[j];
        const eye2 = eyes[id2];
        // Allow mutual link-back if eye2 already targets eye1, but never steal
        // an eye paired with someone else.
        if (
          !eye2 ||
          eye2.status === "disappearing" ||
          (result[id2] && result[id2] !== id1)
        ) {
          continue;
        }

        if (distance3(eye1.position, eye2.position) < threshold) {
          result[id1] = eye2.id;
          break;
        }
      }
    }
  }

  return result;
};
