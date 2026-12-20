export const EYE_RADIUS = 8;
export const GROUND_Y_POSITION = -20;
export const EYE_Y_POSITION = GROUND_Y_POSITION + EYE_RADIUS + 0.1;

// Soft radial bounds keeping art cubes and AI agents clustered inside the
// gallery instead of drifting hundreds of units into empty grid void.
export const ARENA_RADIUS = 120;
export const PLAYER_ARENA_RADIUS = 160;

// Three.js camera layer reserved for the local player's own avatar eyeball:
// hidden from the local first-person camera (layer 0 only) so it never clips
// the user's view, while enabled on AI agent POV cameras so Orion & Nova see
// the Host's eyeball too.
export const LOCAL_AVATAR_LAYER = 1;
