// Google Cloud TTS behind the Worker's /api/tts route. Server-only: bundled
// into the Worker by Wrangler, never by Vite.
//
// Protected by the same auth policy as /api/ai/* (no anonymous Chirp3-HD
// billing), deduplicated across viewers via Cloudflare Edge Cache keyed by
// SHA-256(voiceName + text), and capped globally in the EventHub DO SQLite
// budget ledger.
import { z } from "zod";

import {
  actionError,
  actionOk,
  type ActionResult,
} from "../domain/actionResult";
import { log } from "../lib/log";
import { retry } from "../lib/retry";

import { consumeDurableBudget } from "./aiGuard";
import { getGoogleAccessToken } from "./googleAuth";

import type { AiAuthResolution } from "./auth";

const TTS_ENDPOINT = "https://texttospeech.googleapis.com/v1/text:synthesize";
const TTS_CACHE_TTL_SECONDS = 86_400;

const chirp3Voices = [
  "en-GB-Chirp3-HD-Aoede",
  "en-GB-Chirp3-HD-Charon",
  "en-GB-Chirp3-HD-Fenrir",
  "en-GB-Chirp3-HD-Kore",
  "en-GB-Chirp3-HD-Leda",
  "en-GB-Chirp3-HD-Orus",
  "en-GB-Chirp3-HD-Puck",
  "en-GB-Chirp3-HD-Zephyr",
  "en-IN-Chirp3-HD-Aoede",
  "en-IN-Chirp3-HD-Charon",
  "en-IN-Chirp3-HD-Fenrir",
  "en-IN-Chirp3-HD-Kore",
  "en-IN-Chirp3-HD-Leda",
  "en-IN-Chirp3-HD-Orus",
  "en-IN-Chirp3-HD-Puck",
  "en-IN-Chirp3-HD-Zephyr",
  "en-US-Chirp3-HD-Aoede",
  "en-US-Chirp3-HD-Charon",
  "en-US-Chirp3-HD-Fenrir",
  "en-US-Chirp3-HD-Kore",
  "en-US-Chirp3-HD-Leda",
  "en-US-Chirp3-HD-Orus",
  "en-US-Chirp3-HD-Puck",
  "en-US-Chirp3-HD-Zephyr",
];

const SynthesizeSpeechParamsSchema = z.object({
  text: z.string().min(1, "Text cannot be empty.").max(1000, "Text too long."),
  userId: z.string().min(1, "User ID cannot be empty."),
});

type SynthesizeSpeechParams = z.infer<typeof SynthesizeSpeechParamsSchema>;

export type SynthesizeSpeechResult = ActionResult<{ audioBase64: string }>;

// Deterministically map a userId to a voice so each speaker is consistent.
const getVoiceForUser = (userId: string): string => {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    const char = userId.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  const voiceIndex = Math.abs(hash) % chirp3Voices.length;
  return chirp3Voices[voiceIndex];
};

const sha256Hex = async (input: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

const getEdgeCache = (): Cache | undefined =>
  typeof caches !== "undefined"
    ? (caches as unknown as { default?: Cache }).default
    : undefined;

const performSynthesis = async (
  text: string,
  voiceName: string,
  languageCode: string,
): Promise<SynthesizeSpeechResult> => {
  try {
    const audioContent = await retry(
      async () => {
        const token = await getGoogleAccessToken();
        const res = await fetch(TTS_ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            input: { text },
            voice: { name: voiceName, languageCode },
            audioConfig: { audioEncoding: "MP3" },
          }),
        });
        if (!res.ok) {
          throw new Error(
            `TTS ${res.status}: ${(await res.text()).slice(0, 200)}`,
          );
        }
        const data = (await res.json()) as { audioContent?: string };
        if (!data.audioContent) throw new Error("No audio content");
        return data.audioContent;
      },
      { attempts: 2 },
    );
    return actionOk({ audioBase64: audioContent });
  } catch (error) {
    log.error("tts", "Synthesis error", { error: String(error) });
    return actionError("unavailable");
  }
};

export const synthesizeSpeech = async (
  env: Env,
  ctx: ExecutionContext,
  params: SynthesizeSpeechParams,
  auth: AiAuthResolution,
): Promise<SynthesizeSpeechResult> => {
  if (auth.mode !== "owner" && auth.mode !== "open") {
    return actionError("unauthorized");
  }

  const ttsEnabled = process.env["TTS_ENABLED"] !== "false";
  if (!ttsEnabled) {
    return actionError("unavailable");
  }

  const validationResult = SynthesizeSpeechParamsSchema.safeParse(params);
  if (!validationResult.success) {
    log.warn("tts", "Invalid parameters", {
      details: validationResult.error.flatten(),
    });
    return actionError("invalid-input");
  }

  const { text, userId } = validationResult.data;
  const voiceName = getVoiceForUser(userId);
  const languageCode = voiceName.split("-").slice(0, 2).join("-");

  // Check Cloudflare Edge Cache first so multiple viewers hearing the same
  // message never trigger duplicate billable Chirp3-HD synthesis calls.
  const cache = getEdgeCache();
  let cacheKey: Request | undefined;
  if (cache) {
    try {
      const hash = await sha256Hex(`${voiceName}\0${text}`);
      cacheKey = new Request(`https://planeo-tts-cache.internal/v1/${hash}`);
      const cached = await cache.match(cacheKey);
      if (cached) {
        const audioBase64 = await cached.text();
        if (audioBase64) return actionOk({ audioBase64 });
      }
    } catch {
      // Cache lookup failure falls through cleanly to synthesis.
    }
  }

  // Only a valid cache miss may consume a durable TTS budget slot.
  const budget = await consumeDurableBudget(env, "tts");
  if (!budget.allowed) {
    log.warn("tts", "Durable TTS budget reached; skipping synthesis");
    return actionError("rate-limited");
  }

  const result = await performSynthesis(text, voiceName, languageCode);
  if (result.ok && cache && cacheKey) {
    const cachedResponse = new Response(result.value.audioBase64, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, max-age=${TTS_CACHE_TTL_SECONDS}`,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, cachedResponse).catch(() => {}));
  }

  return result;
};
