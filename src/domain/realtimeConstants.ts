// Shared real-time lifecycle & budget constants. Imported by both the EventHub
// Durable Object (via relative path — it is Wrangler-bundled) and the client,
// so the two sides stay strictly aligned on purge clocks and free-tier caps.
export const EYE_MAX_AGE_MS = 30_000;
export const EYE_PURGE_INTERVAL_MS = 10_000;

// The offscreen size at which each AI agent's view is rendered and captured
// (the render target, the capture readback, and the HUD thumbnail's aspect).
export const AGENT_VIEW_WIDTH = 320;
export const AGENT_VIEW_HEIGHT = 200;

// Shared Workers AI Neuron budget ceilings (matched to Cloudflare's 10,000 free
// Neurons/UTC-day allowance with a 1,500-Neuron $0 safety buffer).
export const DEFAULT_AI_NEURONS_DAILY_LIMIT = 8_500;
// Neurons reserved exclusively for Gemma 4 vision/chat once Aura-1 speech uses
// its daily slice, so TTS can never starve agent reasoning or live captions.
export const TTS_AI_NEURON_RESERVE = 1_200;
// Minimum upfront Neuron reservations so client HUD cap indicators match the
// server's exact acceptance threshold instead of staying "Live" with 18 Neurons left.
export const MIN_AI_RESERVATION_NEURONS = 25;
export const MIN_TTS_RESERVATION_NEURONS = 120;
