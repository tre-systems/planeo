/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

// Build-time client env vars (inlined by Vite; set in .env / .env.local).
interface ImportMetaEnv {
  // Write token for gated worlds — trusted-writer builds only (see worldAuth).
  readonly VITE_WORLD_WRITE_TOKEN?: string;
  // Optional JSON array of { id, displayName } agents matching AI_AGENTS_CONFIG
  // for initial render before the EventHub DO pushes its authoritative roster.
  readonly VITE_AI_AGENTS_CONFIG?: string;
  // "false" disables client-side TTS playback.
  readonly VITE_TTS_ENABLED?: string;
  // "true" exposes the debug store handles for the e2e suite.
  readonly VITE_E2E?: string;
}
