// Server-only: bundled into the Worker by Wrangler, never by Vite — nothing
// under src/server/ may be imported from client code.
import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentConfig,
} from "@google/genai";

import { log } from "../lib/log";
import { retry } from "../lib/retry";

let genAIClient: GoogleGenAI | null = null;

// Shape of a Google AI error that may carry safety feedback we want to log.
interface GoogleAIError extends Error {
  response?: {
    candidates?: Array<{
      safetyRatings?: Array<Record<string, unknown>>;
    }>;
  };
}

// Returns a request-scoped GoogleGenAI client when a visitor supplies a BYOK
// key (never cached in module state), or the lazily cached server singleton
// keyed by GOOGLE_AI_API_KEY.
export const getGoogleAIClient = (apiKeyOverride?: string): GoogleGenAI => {
  if (apiKeyOverride) {
    return new GoogleGenAI({ apiKey: apiKeyOverride });
  }
  if (genAIClient) {
    return genAIClient;
  }

  const apiKey = process.env["GOOGLE_AI_API_KEY"];
  if (!apiKey) {
    throw new Error("GOOGLE_AI_API_KEY is not set");
  }

  genAIClient = new GoogleGenAI({ apiKey });
  return genAIClient;
};

// Active model names. Defaults target Gemini 3.5 Flash-Lite — Google's current
// GA low-latency multimodal tier for high-frequency agent loops. Override per
// deployment via env (GOOGLE_TEXT_MODEL / GOOGLE_VISION_MODEL) so model churn
// never needs a code change.
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const getActiveTextModelName = (): string =>
  process.env["GOOGLE_TEXT_MODEL"] || DEFAULT_GEMINI_MODEL;

export const getActiveVisionModelName = (): string =>
  process.env["GOOGLE_VISION_MODEL"] || DEFAULT_GEMINI_MODEL;

type AIConfigOverrides = Partial<GenerateContentConfig>;

// Calls the text model for a completion, returning undefined on error or empty
// output so callers can degrade gracefully.
export const generateTextCompletion = async (
  prompt: string,
  configOverrides?: AIConfigOverrides,
  apiKeyOverride?: string,
): Promise<string | undefined> => {
  try {
    const genAI: GoogleGenAI = getGoogleAIClient(apiKeyOverride);
    const model = getActiveTextModelName();

    // @google/genai takes model parameters under `config` (the old
    // @google/generative-ai SDK's top-level `generationConfig`/`safetySettings`
    // fields are silently ignored). Minimal thinking keeps latency and billed
    // output tokens bounded on Gemini 3.x models.
    const baseConfig: GenerateContentConfig = {
      temperature: 0.5,
      topP: 0.8,
      topK: 30,
      frequencyPenalty: 0.3,
      presencePenalty: 0.6,
      candidateCount: 1,
      maxOutputTokens: 150,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    };

    const request = {
      model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: { ...baseConfig, ...configOverrides },
    };

    log.debug("ai.text", "Requesting completion");

    const result = await retry(() => genAI.models.generateContent(request), {
      attempts: 2,
    });
    const text = result.text;

    if (!text || text.trim() === "") {
      log.warn("ai.text", "Empty response from model");
      return undefined;
    }

    return text;
  } catch (error) {
    const gError = error as GoogleAIError;
    log.error("ai.text", "Error during generation", {
      error: error instanceof Error ? error.message : String(error),
      safety: gError.response?.candidates?.[0]?.safetyRatings,
    });
    return undefined;
  }
};
