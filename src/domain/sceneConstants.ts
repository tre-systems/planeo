export const EYE_RADIUS = 8;
export const GROUND_Y_POSITION = -20;
export const EYE_Y_POSITION = GROUND_Y_POSITION + EYE_RADIUS + 0.1;

// Three.js camera layer reserved for the local player's own avatar eyeball:
// hidden from the local first-person camera (layer 0 only) so it never clips
// the user's view, while enabled on AI agent POV cameras so Orion & Nova see
// the Host's eyeball too.
export const LOCAL_AVATAR_LAYER = 1;
