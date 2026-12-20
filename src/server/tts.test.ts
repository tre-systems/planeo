import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_WORKERS_AI_TTS_MODEL,
  MAX_TTS_CHARS,
  estimateAuraNeurons,
  getAuraSpeakerForAgent,
  isNearDuplicateLine,
  isWorkersTtsAvailable,
  normalizeSpeechKey,
  prepareSpeechText,
  synthesizeAuraSpeech,
} from "./tts";

describe("Workers AI Aura-1 TTS helpers", () => {
  it("assigns distinct deterministic speakers to Orion, Nova, Vega, and custom agents", () => {
    expect(getAuraSpeakerForAgent("ai-agent-1")).toBe("orion");
    expect(getAuraSpeakerForAgent("ai-agent-2")).toBe("luna");
    expect(getAuraSpeakerForAgent("ai-agent-3")).toBe("athena");

    const customA1 = getAuraSpeakerForAgent("ai-agent-4");
    const customA2 = getAuraSpeakerForAgent("ai-agent-4");
    expect(customA1).toBe(customA2);
    expect(customA1).not.toBe("orion");
    expect(customA1).not.toBe("luna");
    expect(customA1).not.toBe("athena");
  });

  it("normalizes phrases and detects near-duplicate autonomous lines", () => {
    expect(normalizeSpeechKey("  Hello, Nova!!  ")).toBe("hello nova");
    expect(
      isNearDuplicateLine("Everything is so dark, I only see the green grid!", [
        "Everything is so dark, I can only see this green grid.",
      ]),
    ).toBe(true);
    expect(
      isNearDuplicateLine("Look at the brushwork on that blue cube, Vega!", [
        "Everything is so dark, I can only see this green grid.",
      ]),
    ).toBe(false);
  });

  it("normalizes and caps speech text cleanly without mid-word truncation", () => {
    expect(prepareSpeechText("  Hello   world!  ")).toBe("Hello world!");
    expect(prepareSpeechText("/help")).toBe("");
    expect(prepareSpeechText("   ")).toBe("");

    const longSentence =
      "Exploring the neon horizon with bright cubes. ".repeat(12);
    const prepared = prepareSpeechText(longSentence);
    expect(prepared.length).toBeGreaterThan(40);
    expect(prepared.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
    expect(prepared.endsWith(".") || !prepared.endsWith(" ")).toBe(true);
  });

  it("conservatively estimates Aura-1 Neurons per character", () => {
    expect(estimateAuraNeurons("Hi")).toBe(15);
    expect(estimateAuraNeurons("a".repeat(100))).toBe(145);
    expect(estimateAuraNeurons("a".repeat(240))).toBe(348);
  });

  it("detects availability respecting TTS_ENABLED and AI_WORKERS_AI_DISABLED", () => {
    const fakeAi = { run: vi.fn() } as unknown as Env["AI"];
    expect(isWorkersTtsAvailable({ AI: fakeAi })).toBe(true);
    expect(isWorkersTtsAvailable({ AI: fakeAi, TTS_ENABLED: "false" })).toBe(
      false,
    );
    expect(
      isWorkersTtsAvailable({ AI: fakeAi, AI_WORKERS_AI_DISABLED: "true" }),
    ).toBe(false);
    expect(isWorkersTtsAvailable({})).toBe(false);
  });

  it("synthesizes MP3 bytes from a raw Response returned by env.AI.run", async () => {
    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01]);
    const run = vi.fn().mockResolvedValue(
      new Response(mp3Bytes, {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      }),
    );

    const res = await synthesizeAuraSpeech(
      { AI: { run } as unknown as Env["AI"] },
      "I spot a glowing red cube ahead!",
      "orion",
    );

    expect(run).toHaveBeenCalledWith(
      DEFAULT_WORKERS_AI_TTS_MODEL,
      {
        text: "I spot a glowing red cube ahead!",
        speaker: "orion",
        encoding: "mp3",
      },
      { returnRawResponse: true },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.mimeType).toBe("audio/mpeg");
      expect(res.speaker).toBe("orion");
      expect(Array.from(res.audio)).toEqual(Array.from(mp3Bytes));
    }
  });

  it("returns unavailable when Workers AI errors without retrying", async () => {
    const run = vi.fn().mockRejectedValue(new Error("upstream 503"));
    const res = await synthesizeAuraSpeech(
      { AI: { run } as unknown as Env["AI"] },
      "Hello",
      "luna",
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ ok: false, reason: "unavailable" });
  });
});
