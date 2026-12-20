// Deterministic mapping from a server box id to its Met Museum Open Access
// artwork and vertical display face so every connected human and AI POV camera
// sees the exact same painting on the exact same side of each cube.

export const ART_IMAGE_URLS = [
  "/art/image_1.jpg",
  "/art/image_2.jpg",
  "/art/image_3.jpg",
  "/art/image_4.jpg",
] as const;

// Three.js BoxGeometry material group indices for the four vertical side faces:
// 4 (+Z, facing visitors spawning toward +Z), 0 (+X), 5 (-Z), 1 (-X).
// Excludes 2 (+Y top) and 3 (-Y bottom) so paintings stay visible at eye level.
const VERTICAL_FACE_INDICES = [4, 0, 5, 1] as const;

const hashString = (input: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

export interface BoxArtworkAssignment {
  artUrl: string;
  faceIndex: number;
  materialAttachName: string;
}

export const getBoxArtwork = (boxId: string): BoxArtworkAssignment => {
  const numbered = /^box_(\d+)$/.exec(boxId);
  const index = numbered
    ? Math.max(0, Number.parseInt(numbered[1], 10) - 1)
    : hashString(boxId);
  const artUrl = ART_IMAGE_URLS[index % ART_IMAGE_URLS.length];
  const faceIndex = VERTICAL_FACE_INDICES[index % VERTICAL_FACE_INDICES.length];
  return {
    artUrl,
    faceIndex,
    materialAttachName: `material-${faceIndex}`,
  };
};
