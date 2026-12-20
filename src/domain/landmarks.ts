// Shared architectural landmark metadata for the Planeo neon-grid gallery.
// Used both by the 3D GalleryEnvironment renderer and by the AI agents'
// spatial radar so Orion, Nova, and Vega can reference and navigate toward
// real physical places in the world.

export interface GalleryLandmark {
  id: string;
  name: string;
  x: number;
  z: number;
  accent: string;
  shortDesc: string;
}

// Radius of the glowing circular Central Plinth showcase stage at (0, 0).
export const CENTRAL_PLINTH_RADIUS = 18;

export const GALLERY_LANDMARKS: readonly GalleryLandmark[] = [
  {
    id: "central-plinth",
    name: "Central Plinth",
    x: 0,
    z: 0,
    accent: "#4ade80",
    shortDesc: "glowing showcase stage at center",
  },
  {
    id: "north-obelisk",
    name: "North Obelisk",
    x: 0,
    z: -96,
    accent: "#38bdf8",
    shortDesc: "tall cyan monolith at north edge",
  },
  {
    id: "east-archway",
    name: "East Archway",
    x: 96,
    z: 0,
    accent: "#c084fc",
    shortDesc: "glowing violet portal arch at east edge",
  },
  {
    id: "west-spire",
    name: "West Spire",
    x: -96,
    z: 0,
    accent: "#fbbf24",
    shortDesc: "floating amber beacon at west edge",
  },
  {
    id: "south-pillars",
    name: "South Pillars",
    x: 0,
    z: 96,
    accent: "#6ee7b7",
    shortDesc: "twin emerald entrance pillars at south edge",
  },
];

export interface PlinthBoxCandidate {
  id: string;
  color: string;
  x: number;
  z: number;
}

// Returns the closest art cube currently resting on the Central Plinth (within
// CENTRAL_PLINTH_RADIUS of the origin), or null if the stage is empty.
export const findPlinthBox = <T extends PlinthBoxCandidate>(
  boxes: readonly T[],
): T | null => {
  let closest: T | null = null;
  let closestDist = CENTRAL_PLINTH_RADIUS;
  for (const box of boxes) {
    const dist = Math.hypot(box.x, box.z);
    if (dist <= closestDist) {
      closestDist = dist;
      closest = box;
    }
  }
  return closest;
};
