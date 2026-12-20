// Cloudflare Workers AI client for Planeo's free-tier default model
// (@cf/google/gemma-4-26b-a4b-it). Server-only: bundled by Wrangler, never by
// Vite, so all imports are relative.
//
// Cost-safety invariants:
// - Always disables Gemma 4's hidden thinking mode (`enable_thinking: false`)
//   so reasoning tokens cannot inflate latency or Neuron spend.
// - Hard-caps `max_tokens` (220 for vision decisions, 120 for text chat).
// - Runs a single attempt (no retry loop) so transient failures never double
//   token burn; the client's next tick retries naturally.
// - Reports actual Cloudflare `usage.neurons` back to the Durable Object ledger
//   so rolling 24h usage stays strictly inside the 10,000 free Neurons/day tier.
import { AIResponseSchema, type ParsedAIResponse } from "../domain/aiAction";
import { log } from "../lib/log";

export const DEFAULT_WORKERS_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";

// Cloudflare published Neuron conversion for @cf/google/gemma-4-26b-a4b-it
// ($0.10/1M input = 9,091 Neurons, $0.30/1M output = 27,273 Neurons).
const GEMMA4_INPUT_NEURONS_PER_M = 9_091;
const GEMMA4_OUTPUT_NEURONS_PER_M = 27_273;

// Pessimistic upfront reservations deducted BEFORE calling env.AI.run so
// concurrent requests cannot race past the daily Neuron ceiling. Reconciled to
// exact `usage.neurons` once inference returns (a typical vision turn uses
// ~4.5-8 Neurons; text chat uses ~1.5-4 Neurons).
export const ESTIMATED_VISION_NEURONS = 25;
export const ESTIMATED_CHAT_NEURONS = 10;

export const WORKERS_AI_DECISION_MAX_TOKENS = 240;
export const WORKERS_AI_CHAT_MAX_TOKENS = 120;

// Keep the Workers AI schema flat and free of `minLength`/`minimum`/`maximum`
// constraints (which can trigger verbose whitespace stalls in vLLM's JSON
// grammar compiler). A single `amount` field avoids asking the model to emit
// contradictory `distance` + `degrees` keys; `parseAndNormalizeDecisionJson`
// maps `amount` onto `distance` (1-5) or `degrees` (1-45) and validates via
// AIResponseSchema.
export const aiResponseJsonSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    chatMessage: { type: "string" },
    memoryNote: { type: "string" },
    currentGoal: { type: "string" },
    action: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["approach", "lookAt", "move", "turn"] },
        target: { type: "string" },
        direction: {
          type: "string",
          enum: ["forward", "backward", "left", "right"],
        },
        amount: { type: "number" },
      },
      required: ["type", "target", "direction", "amount"],
      additionalProperties: false,
    },
  },
  required: ["chatMessage", "memoryNote", "currentGoal", "action"],
  additionalProperties: false,
};

// Workers AI compiles `json_schema` into a structural grammar without injecting
// schema `description`s into the prompt, so append a brief field guide so
// Gemma 4 uses semantic targeting (`approach` / `lookAt`) naturally alongside
// direct `move` / `turn` actions.
const WORKERS_AI_DECISION_FORMAT_GUIDE = `

Respond ONLY as compact single-line JSON with these exact keys:
- "chatMessage": one punchy spoken line (max 12 words) reacting to a landmark, cube, agent, or visitor — OR "" (empty string) when simply moving/turning with nothing new to say. Never repeat recent lines.
- "memoryNote": short factual note under 12 words about something new you noticed (or "" if nothing new).
- "currentGoal": short active intention under 10 words to pursue across turns (e.g. "Meet Vega by the East Archway" or "Push yellow cube onto Central Plinth").
- "action": pick the most natural action:
  * {"type":"approach","target":"<name>","direction":"forward","amount":1} — smoothly turn and glide over to any named agent, visitor, colored cube (e.g. "red cube"), or landmark ("Central Plinth", "North Obelisk", "East Archway", "West Spire", "South Pillars").
  * {"type":"lookAt","target":"<name>","direction":"left","amount":1} — smoothly turn in place to gaze directly at that agent, visitor, cube, or landmark.
  * {"type":"move","target":"","direction":"forward"|"backward","amount":1-5} — travel forward (e.g. to push a cube right ahead of you) or step back.
  * {"type":"turn","target":"","direction":"left"|"right","amount":15-180} — rotate left or right by 15-180 degrees to scan the room.`;

export interface WorkersAiUsageLike {
  prompt_tokens?: number;
  completion_tokens?: number;
  neurons?: number;
}

export interface WorkersAiOutputLike {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  response?: string;
  usage?: WorkersAiUsageLike;
}

export const isWorkersAiAvailable = (
  env?: Partial<Env> & Record<string, unknown>,
): boolean => {
  if (!env?.AI) return false;
  if (
    String(env["AI_WORKERS_AI_DISABLED"] ?? "") === "true" ||
    process.env["AI_WORKERS_AI_DISABLED"] === "true"
  ) {
    return false;
  }
  return true;
};

export const getActiveWorkersAiModelName = (
  env?: Partial<Env> & Record<string, unknown>,
): string => {
  const fromEnv =
    typeof env?.["WORKERS_AI_MODEL"] === "string"
      ? env["WORKERS_AI_MODEL"].trim()
      : "";
  return (
    fromEnv ||
    process.env["WORKERS_AI_MODEL"]?.trim() ||
    DEFAULT_WORKERS_AI_MODEL
  );
};

export const calculateWorkersAiNeurons = (
  usage: WorkersAiUsageLike | undefined,
  fallbackNeurons: number,
): number => {
  if (
    usage &&
    typeof usage.neurons === "number" &&
    Number.isFinite(usage.neurons) &&
    usage.neurons > 0
  ) {
    return usage.neurons;
  }
  if (
    usage &&
    typeof usage.prompt_tokens === "number" &&
    typeof usage.completion_tokens === "number" &&
    Number.isFinite(usage.prompt_tokens) &&
    Number.isFinite(usage.completion_tokens)
  ) {
    const computed =
      (usage.prompt_tokens * GEMMA4_INPUT_NEURONS_PER_M +
        usage.completion_tokens * GEMMA4_OUTPUT_NEURONS_PER_M) /
      1_000_000;
    if (computed > 0) return computed;
  }
  return fallbackNeurons;
};

export const extractWorkersAiText = (output: unknown): string | undefined => {
  if (!output || typeof output !== "object") return undefined;
  const typed = output as WorkersAiOutputLike;
  const choiceContent = typed.choices?.[0]?.message?.content;
  if (typeof choiceContent === "string" && choiceContent.trim()) {
    return choiceContent.trim();
  }
  if (typeof typed.response === "string" && typed.response.trim()) {
    return typed.response.trim();
  }
  return undefined;
};

const stripCodeFences = (raw: string): string => {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
};

const extractJsonCandidate = (raw: string): string => {
  const unfenced = stripCodeFences(raw);
  if (unfenced.startsWith("{") && unfenced.endsWith("}")) return unfenced;
  const first = unfenced.indexOf("{");
  const last = unfenced.lastIndexOf("}");
  if (first !== -1 && last > first) {
    return unfenced.slice(first, last + 1);
  }
  return unfenced;
};

const cleanOptionalString = (
  value: unknown,
  maxLength?: number,
): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return undefined;
  return maxLength ? trimmed.slice(0, maxLength) : trimmed;
};

// Parses model JSON defensively against minor open-model formatting quirks
// (markdown code fences, literal "null" strings on optional fields, or slightly
// out-of-range numeric arguments) while still validating strictly against
// AIResponseSchema.
export const parseAndNormalizeDecisionJson = (
  rawText: string,
): ParsedAIResponse | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonCandidate(rawText));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }

  const record = parsed as Record<string, unknown>;
  const normalized: Record<string, unknown> = {};

  const chatMessage = cleanOptionalString(record["chatMessage"], 360);
  if (chatMessage) normalized["chatMessage"] = chatMessage;

  const memoryNote = cleanOptionalString(record["memoryNote"], 160);
  if (memoryNote) normalized["memoryNote"] = memoryNote;

  const currentGoal = cleanOptionalString(record["currentGoal"], 100);
  if (currentGoal) normalized["currentGoal"] = currentGoal;

  const rawAction = record["action"];
  if (rawAction === null || rawAction === undefined) {
    normalized["action"] = null;
  } else if (typeof rawAction === "object" && !Array.isArray(rawAction)) {
    const a = rawAction as Record<string, unknown>;
    if (a["type"] === "none") {
      normalized["action"] = { type: "none" };
    } else if (a["type"] === "approach" || a["type"] === "lookAt") {
      const target = cleanOptionalString(a["target"], 60);
      if (target) {
        normalized["action"] = { type: a["type"], target };
      } else {
        // Fallback cleanly to a gentle scan turn if the model omitted target.
        const direction = a["direction"] === "right" ? "right" : "left";
        normalized["action"] = { type: "turn", direction, degrees: 35 };
      }
    } else if (a["type"] === "move") {
      const direction = a["direction"] === "backward" ? "backward" : "forward";
      const rawDist = Number(a["distance"] ?? a["amount"]);
      const distance = Number.isFinite(rawDist)
        ? Math.max(1, Math.min(5, Math.round(rawDist)))
        : 2;
      normalized["action"] = { type: "move", direction, distance };
    } else if (a["type"] === "turn") {
      const direction = a["direction"] === "right" ? "right" : "left";
      const rawDeg = Number(a["degrees"] ?? a["amount"]);
      const degrees = Number.isFinite(rawDeg)
        ? Math.max(1, Math.min(180, Math.round(rawDeg)))
        : 45;
      normalized["action"] = { type: "turn", direction, degrees };
    } else {
      normalized["action"] = rawAction;
    }
  } else {
    normalized["action"] = rawAction;
  }

  const validated = AIResponseSchema.safeParse(normalized);
  return validated.success ? validated.data : undefined;
};

export interface WorkersAiTextResult {
  text?: string | undefined;
  neurons: number;
}

export const runWorkersAiDecision = async (
  env: Env,
  systemInstruction: string,
  situationText: string,
  imageDataUrl: string,
): Promise<WorkersAiTextResult> => {
  const model = getActiveWorkersAiModelName(
    env as Partial<Env> & Record<string, unknown>,
  );
  const output = (await env.AI.run(model as "@cf/google/gemma-4-26b-a4b-it", {
    messages: [
      {
        role: "system",
        content: `${systemInstruction}${WORKERS_AI_DECISION_FORMAT_GUIDE}`,
      },
      {
        role: "user",
        content: [
          { type: "text", text: situationText },
          { type: "image_url", image_url: { url: imageDataUrl } },
        ],
      },
    ],
    temperature: 0.7,
    top_p: 0.9,
    max_tokens: WORKERS_AI_DECISION_MAX_TOKENS,
    chat_template_kwargs: { enable_thinking: false },
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "planeo_agent_decision",
        strict: true,
        schema: aiResponseJsonSchema,
      },
    },
  })) as WorkersAiOutputLike;

  const neurons = calculateWorkersAiNeurons(
    output?.usage,
    ESTIMATED_VISION_NEURONS,
  );
  const text = extractWorkersAiText(output);
  log.debug("workers-ai.decision", "Completed Workers AI vision decision", {
    model,
    neurons: Number(neurons.toFixed(2)),
    promptTokens: output?.usage?.prompt_tokens,
    completionTokens: output?.usage?.completion_tokens,
  });
  return { text, neurons };
};

export const runWorkersAiChat = async (
  env: Env,
  systemInstruction: string,
  prompt: string,
): Promise<WorkersAiTextResult> => {
  const model = getActiveWorkersAiModelName(
    env as Partial<Env> & Record<string, unknown>,
  );
  const output = (await env.AI.run(model as "@cf/google/gemma-4-26b-a4b-it", {
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: prompt },
    ],
    temperature: 0.5,
    top_p: 0.8,
    max_tokens: WORKERS_AI_CHAT_MAX_TOKENS,
    chat_template_kwargs: { enable_thinking: false },
  })) as WorkersAiOutputLike;

  const neurons = calculateWorkersAiNeurons(
    output?.usage,
    ESTIMATED_CHAT_NEURONS,
  );
  const text = extractWorkersAiText(output);
  log.debug("workers-ai.chat", "Completed Workers AI chat completion", {
    model,
    neurons: Number(neurons.toFixed(2)),
    promptTokens: output?.usage?.prompt_tokens,
    completionTokens: output?.usage?.completion_tokens,
  });
  return { text, neurons };
};
