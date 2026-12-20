// Shared agent speech synthesis via Cloudflare Workers AI (@cf/deepgram/aura-1).
// Server-only: bundled into the Worker by Wrangler, never by Vite.
//
// Synthesis is invoked strictly from the EventHub Durable Object's single-flight
// `getOrSynthesizeAgentAudio(messageId)` path so audio is generated AT MOST ONCE
// globally across all connected viewers, strictly for real AI agent messages in
// `recentChat`, and accounted against the shared DO SQLite daily Neuron ceiling
// (staying safely under Cloudflare's 10,000 free Neurons/day allowance).
import { log } from "../lib/log";

export const DEFAULT_WORKERS_AI_TTS_MODEL = "@cf/deepgram/aura-1";
export const MAX_TTS_CHARS = 240;
export const MAX_TTS_AUDIO_BYTES = 512 * 1024; // 512 KB sanity cap (~30 s MP3)

// Cloudflare Workers AI Deepgram Aura-1 speakers.
export const AURA_SPEAKERS = [
  "orion",
  "luna",
  "asteria",
  "arcas",
  "athena",
  "orpheus",
  "hera",
  "helios",
  "stella",
  "perseus",
  "angus",
  "zeus",
] as const;

export type AuraSpeaker = (typeof AURA_SPEAKERS)[number];

// Remaining pool for any custom configured AI agents beyond Orion & Nova.
const EXTRA_AGENT_SPEAKERS: readonly AuraSpeaker[] = AURA_SPEAKERS.slice(2);

export interface WorkersTtsEnvLike {
  AI?: Env["AI"] | undefined;
  TTS_ENABLED?: string | undefined;
  WORKERS_AI_TTS_MODEL?: string | undefined;
  AI_WORKERS_AI_DISABLED?: string | undefined;
}

export type AuraSynthesisResult =
  | { ok: true; audio: Uint8Array; mimeType: string; speaker: AuraSpeaker }
  | { ok: false; reason: "unavailable" | "invalid-input" };

export const getActiveWorkersTtsModelName = (env?: WorkersTtsEnvLike): string =>
  (env?.WORKERS_AI_TTS_MODEL || DEFAULT_WORKERS_AI_TTS_MODEL).trim();

export const isWorkersTtsAvailable = (env?: WorkersTtsEnvLike): boolean => {
  if (!env) return false;
  if (
    env.TTS_ENABLED === "false" ||
    (typeof process !== "undefined" && process.env?.["TTS_ENABLED"] === "false")
  ) {
    return false;
  }
  if (env.AI_WORKERS_AI_DISABLED === "true") return false;
  return Boolean(env.AI && typeof env.AI.run === "function");
};

// Deterministically assign distinct natural Deepgram voices: Orion gets the
// crisp male `orion` voice, Nova gets the clear female `luna` voice, and any
// additional custom agents hash cleanly across the remaining 10 voices.
export const getAuraSpeakerForAgent = (agentId: string): AuraSpeaker => {
  if (agentId === "ai-agent-1") return "orion";
  if (agentId === "ai-agent-2") return "luna";
  let hash = 0;
  for (let i = 0; i < agentId.length; i++) {
    hash = (hash * 31 + agentId.charCodeAt(i)) | 0;
  }
  return EXTRA_AGENT_SPEAKERS[Math.abs(hash) % EXTRA_AGENT_SPEAKERS.length];
};

// Normalize and cap agent text for synthesis without slicing mid-word.
export const prepareSpeechText = (raw: string): string => {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.startsWith("/")) return "";
  if (cleaned.length <= MAX_TTS_CHARS) return cleaned;
  const sliced = cleaned.slice(0, MAX_TTS_CHARS);
  const lastBreak = Math.max(
    sliced.lastIndexOf(". "),
    sliced.lastIndexOf("! "),
    sliced.lastIndexOf("? "),
    sliced.lastIndexOf(" "),
  );
  return (lastBreak > 40 ? sliced.slice(0, lastBreak) : sliced).trim();
};

// Cloudflare bills @cf/deepgram/aura-1 at $0.015 / 1k chars ≈ 1,363.64 Neurons
// per 1,000 input characters. Reserve a ~6% conservative margin so combined
// Gemma 4 + Aura-1 usage never exceeds the free 10,000 Neurons/day tier.
export const estimateAuraNeurons = (text: string): number =>
  Math.max(15, Math.ceil(text.length * 1.45));

const decodeBase64ToBytes = (b64: string): Uint8Array => {
  const cleaned = b64.includes(",") ? b64.slice(b64.indexOf(",") + 1) : b64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

const readStreamToBytes = async (
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> => {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_TTS_AUDIO_BYTES) {
          throw new Error("TTS audio exceeded max size");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
};

const extractAudioBytes = async (raw: unknown): Promise<Uint8Array | null> => {
  if (!raw) return null;
  if (raw instanceof Response) {
    if (!raw.ok) {
      const detail = await raw.text().catch(() => "");
      throw new Error(`Aura TTS HTTP ${raw.status}: ${detail.slice(0, 160)}`);
    }
    return new Uint8Array(await raw.arrayBuffer());
  }
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (typeof ReadableStream !== "undefined" && raw instanceof ReadableStream) {
    return readStreamToBytes(raw as ReadableStream<Uint8Array>);
  }
  if (typeof raw === "string" && raw.length > 0) {
    return decodeBase64ToBytes(raw);
  }
  if (typeof raw === "object" && "audio" in raw) {
    const audioVal = (raw as { audio?: unknown }).audio;
    if (typeof audioVal === "string" && audioVal.length > 0) {
      return decodeBase64ToBytes(audioVal);
    }
  }
  return null;
};

// Single-attempt Workers AI Deepgram Aura-1 synthesis (no retries so transient
// errors can never double-spend Neurons).
export const synthesizeAuraSpeech = async (
  env: WorkersTtsEnvLike,
  rawText: string,
  speaker: AuraSpeaker,
): Promise<AuraSynthesisResult> => {
  if (!isWorkersTtsAvailable(env) || !env.AI) {
    return { ok: false, reason: "unavailable" };
  }
  const text = prepareSpeechText(rawText);
  if (!text) return { ok: false, reason: "invalid-input" };

  const model = getActiveWorkersTtsModelName(env);
  try {
    // Pass returnRawResponse so Cloudflare Workers AI returns a Response with
    // raw audio/mpeg bytes directly.
    const raw = await (
      env.AI.run as (
        m: string,
        input: Record<string, unknown>,
        options?: Record<string, unknown>,
      ) => Promise<unknown>
    )(model, { text, speaker, encoding: "mp3" }, { returnRawResponse: true });

    const audio = await extractAudioBytes(raw);
    if (
      !audio ||
      audio.byteLength === 0 ||
      audio.byteLength > MAX_TTS_AUDIO_BYTES
    ) {
      log.warn("tts", "Workers AI Aura returned invalid audio payload", {
        model,
        speaker,
        bytes: audio?.byteLength ?? 0,
      });
      return { ok: false, reason: "unavailable" };
    }
    return { ok: true, audio, mimeType: "audio/mpeg", speaker };
  } catch (error) {
    log.error("tts", "Workers AI Aura synthesis failed", {
      model,
      speaker,
      error: String(error),
    });
    return { ok: false, reason: "unavailable" };
  }
};
