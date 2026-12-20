import { test, expect } from "@playwright/test";

const API_ENDPOINT = "/api/events";

// The SSE test stashes state on `window` for Playwright to read back across
// page.evaluate / waitForFunction boundaries. This alias names that augmented
// shape once instead of repeating the intersection cast at every access. It is
// compile-time only, so referencing it inside browser-context callbacks is fine.
type TestWindow = Window &
  typeof globalThis & {
    sseReceivedData?: string[];
    eventSource?: EventSource;
  };

test.describe("API Robustness - POST /api/events", () => {
  test("should return 400 for empty payload", async ({ request }) => {
    const response = await request.post(API_ENDPOINT, { data: {} });
    expect(response.status()).toBe(400);
  });

  test("should return 400 for missing 'type' field", async ({ request }) => {
    const response = await request.post(API_ENDPOINT, {
      data: { id: "test", key: "g" },
    });
    expect(response.status()).toBe(400);
  });

  test("should return 400 for invalid 'type' field", async ({ request }) => {
    const response = await request.post(API_ENDPOINT, {
      data: { type: "invalidType", id: "test" },
    });
    expect(response.status()).toBe(400);
  });

  test.describe("Eye Update Event Validation", () => {
    test("should return 400 for missing 'id' in eye event", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: { type: "eyeUpdate", p: [1, 2, 3], t: Date.now() },
      });
      expect(response.status()).toBe(400);
    });

    test("should return 400 for missing 'p' in eye event", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: { type: "eyeUpdate", id: "test", t: Date.now() },
      });
      expect(response.status()).toBe(400);
    });

    test("should return 400 for 'p' not an array in eye event", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: {
          type: "eyeUpdate",
          id: "test",
          p: "not-an-array",
          t: Date.now(),
        },
      });
      expect(response.status()).toBe(400);
    });

    test("should return 400 for 'p' not an array of 3 numbers", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: { type: "eyeUpdate", id: "test", p: [1, 2], t: Date.now() },
      });
      expect(response.status()).toBe(400);
    });

    test("should return 400 for 'p' with non-number elements", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: {
          type: "eyeUpdate",
          id: "test",
          p: [1, "a", 3],
          t: Date.now(),
        },
      });
      expect(response.status()).toBe(400);
    });

    test("should return 400 for missing 't' in eye event", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: { type: "eyeUpdate", id: "test", p: [1, 2, 3] },
      });
      expect(response.status()).toBe(400);
    });

    test("should return 400 for mismatched wire-format version", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: {
          v: 99,
          type: "eyeUpdate",
          id: "version-mismatch-eye",
          p: [1, 2, 3],
          t: Date.now(),
        },
      });
      expect(response.status()).toBe(400);
    });

    test("should return 200 for valid eye event", async ({ request }) => {
      const response = await request.post(API_ENDPOINT, {
        data: {
          type: "eyeUpdate",
          id: "test-valid-eye",
          p: [1, 2, 3],
          t: Date.now(),
        },
      });
      expect(response.ok()).toBeTruthy();
    });

    test("should return 200 for valid eye event with only lookAt (l)", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: {
          type: "eyeUpdate",
          id: "test-valid-eye-lookat",
          l: [4, 5, 6],
          t: Date.now(),
        },
      });
      expect(response.ok()).toBeTruthy();
    });

    test("should return 200 for valid eye event with position (p) and lookAt (l)", async ({
      request,
    }) => {
      const response = await request.post(API_ENDPOINT, {
        data: {
          type: "eyeUpdate",
          id: "test-valid-eye-both",
          p: [1, 2, 3],
          l: [4, 5, 6],
          t: Date.now(),
        },
      });
      expect(response.ok()).toBeTruthy();
    });
  });
});

test.describe("API Robustness - POST /api/events - Chat Message Event", () => {
  test("should return 400 for missing 'text' in chat event", async ({
    request,
  }) => {
    const response = await request.post(API_ENDPOINT, {
      data: {
        type: "chatMessage",
        id: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        userId: "user1",
        timestamp: Date.now(),
      },
    });
    expect(response.status()).toBe(400);
  });

  test("should return 400 for 'text' not a string in chat event", async ({
    request,
  }) => {
    const response = await request.post(API_ENDPOINT, {
      data: {
        type: "chatMessage",
        id: "f47ac10b-58cc-4372-a567-0e02b2c3d480",
        userId: "user2",
        text: 123,
        timestamp: Date.now(),
      },
    });
    expect(response.status()).toBe(400);
  });

  test("should return 200 for valid chat event", async ({ request }) => {
    const response = await request.post(API_ENDPOINT, {
      data: {
        type: "chatMessage",
        id: "f47ac10b-58cc-4372-a567-0e02b2c3d481",
        userId: "user3",
        text: "Hello, world!",
        timestamp: Date.now(),
      },
    });
    expect(response.ok()).toBeTruthy();
  });
});

test.describe("API Robustness - GET /api/events SSE", () => {
  test("should establish SSE connection and receive events", async ({
    page,
  }) => {
    await page.goto("/"); // Go to a page to establish the SSE connection context

    // Evaluate in browser context to set up SSE
    await page.evaluate((apiUrl) => {
      const eventSource = new EventSource(apiUrl);
      eventSource.onmessage = (event) => {
        // Store received data on window for Playwright to access
        (window as TestWindow).sseReceivedData =
          (window as TestWindow).sseReceivedData || [];
        (window as TestWindow).sseReceivedData!.push(event.data);
      };
      eventSource.onerror = (err) => {
        console.error("SSE error:", err);
        eventSource.close(); // Close on error to prevent infinite retries in test
      };
      // Store eventSource on window to close it later if needed
      (window as TestWindow).eventSource = eventSource;
    }, API_ENDPOINT);

    // Wait a moment for the connection to be established
    await page.waitForTimeout(500);

    const testEvent = {
      type: "chatMessage",
      id: crypto.randomUUID(),
      userId: "user-sse",
      text: "SSE Hello",
      timestamp: Date.now(),
    };

    // Send an event using the API
    const postResponse = await page.request.post(API_ENDPOINT, {
      data: testEvent,
    });
    expect(postResponse.ok()).toBeTruthy();

    // Wait for the event to be processed and sent via SSE
    await page
      .waitForFunction(
        (expectedEventId) => {
          const receivedEvents = (window as TestWindow).sseReceivedData || [];
          return receivedEvents.some((eventString) => {
            try {
              const eventData = JSON.parse(eventString);
              return eventData.id === expectedEventId;
            } catch {
              return false;
            }
          });
        },
        testEvent.id, // Pass only the ID to the function
        { timeout: 5000 }, // Adjust timeout as needed
      )
      .catch((e) => {
        console.error("waitForFunction failed:", e);
        throw e; // Re-throw to fail the test
      });

    // Read the stash back into Playwright's context and assert on the payload
    const sseEvents = await page.evaluate(
      () => (window as TestWindow).sseReceivedData ?? [],
    );
    const receivedEvent = sseEvents.find((e) => e.includes(testEvent.id));
    expect(receivedEvent).toBeDefined();
    if (receivedEvent) {
      expect(JSON.parse(receivedEvent)).toMatchObject({ ...testEvent, v: 1 });
    }

    const hostEventRaw = sseEvents.find((e) => e.includes('"type":"host"'));
    expect(hostEventRaw).toBeDefined();
    if (hostEventRaw) {
      const hostEvent = JSON.parse(hostEventRaw);
      expect(hostEvent.v).toBe(1);
      expect(Array.isArray(hostEvent.agents)).toBe(true);
      expect(hostEvent.boxes).toBeDefined();
      expect(hostEvent.boxes.box_1).toMatchObject({
        lv: expect.any(Array),
        av: expect.any(Array),
      });
    }

    // Clean up: Close the SSE connection
    await page.evaluate(() => {
      (window as TestWindow)?.eventSource?.close();
    });
  });
});

test.describe("PWA & Assets", () => {
  test("serves manifest and service worker without intercepting /api", async ({
    page,
    request,
  }) => {
    const manifestRes = await request.get("/manifest.json");
    expect(manifestRes.ok()).toBeTruthy();
    const manifest = await manifestRes.json();
    expect(manifest.name).toBe("Planeo");
    expect(manifest.display).toBe("standalone");

    const swRes = await request.get("/sw.js");
    expect(swRes.ok()).toBeTruthy();
    const swText = await swRes.text();
    expect(swText).toContain("NetworkOnly");

    await page.goto("/");
    const registered = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return false;
      const registration = await navigator.serviceWorker.ready;
      return Boolean(registration.active);
    });
    expect(registered).toBe(true);
  });
});

test.describe("AI Cost Protection & Access Control", () => {
  test("exposes free-tier Neuron budget caps, keeps TTS locked, and enforces payload caps", async ({
    request,
  }) => {
    const statusRes = await request.get("/api/ai/status");
    expect(statusRes.ok()).toBeTruthy();
    const status = await statusRes.json();
    expect(status.authMode).toBe("free-tier");
    expect(status.publicFreeTier).toBe(true);
    // Remote Workers AI is disabled in local Playwright mode so CI stays offline.
    expect(status.serverAiConfigured).toBe(false);
    expect(status.budget).toMatchObject({
      aiHourlyLimit: 200,
      aiDailyLimit: 400,
      aiNeuronsDailyLimit: 7500,
      ttsHourlyLimit: 100,
      ttsDailyLimit: 200,
    });

    // Offline local mode refuses AI calls cleanly without burning external keys.
    const chatRes = await request.post("/api/ai/chat", {
      data: {
        agentId: "ai-agent-1",
        chatHistory: [
          {
            id: "f47ac10b-58cc-4372-a567-0e02b2c3d499",
            userId: "visitor",
            text: "hello",
            timestamp: Date.now(),
          },
        ],
      },
    });
    expect(await chatRes.json()).toEqual({ ok: false, reason: "unavailable" });

    // Oversized image payloads are rejected at the Worker boundary before DO/AI.
    const bloatedImage = "data:image/jpeg;base64," + "A".repeat(70_000);
    const oversizedRes = await request.post("/api/ai/decision", {
      data: {
        agentId: "ai-agent-1",
        imageDataUrl: bloatedImage,
        chatHistory: [],
        selfState: { position: [0, 0], headingDeg: 0, lastActions: [] },
      },
    });
    expect(oversizedRes.status()).toBe(400);
    expect(await oversizedRes.json()).toEqual({
      ok: false,
      reason: "invalid-input",
    });

    // Arbitrary-text POST /api/tts proxy is rejected; shared agent audio is
    // strictly served via GET /api/tts/:messageId for real AI agent messages.
    const ttsPostRes = await request.post("/api/tts", {
      data: { text: "hello", userId: "ai-agent-1" },
    });
    expect(ttsPostRes.status()).toBe(405);
    expect(await ttsPostRes.json()).toEqual({
      ok: false,
      reason: "unauthorized",
    });

    // Unknown message ids return 404.
    const missingTtsRes = await request.get("/api/tts/nonexistent-msg-id");
    expect(missingTtsRes.status()).toBe(404);
    expect(await missingTtsRes.json()).toEqual({
      ok: false,
      reason: "not-found",
    });

    // Human chat messages are never synthesized server-side (404).
    const humanMsgId = crypto.randomUUID();
    const humanPost = await request.post(API_ENDPOINT, {
      data: {
        type: "chatMessage",
        id: humanMsgId,
        userId: "visitor-123",
        text: "Hello world",
        timestamp: Date.now(),
      },
    });
    expect(humanPost.ok()).toBeTruthy();
    const humanTtsRes = await request.get(`/api/tts/${humanMsgId}`);
    expect(humanTtsRes.status()).toBe(404);

    // Real AI agent chat messages reach EventHub's single-flight TTS path and
    // return 503 cleanly when offline local mode disables remote Workers AI.
    const agentMsgId = crypto.randomUUID();
    const agentPost = await request.post(API_ENDPOINT, {
      data: {
        type: "chatMessage",
        id: agentMsgId,
        userId: "ai-agent-1",
        name: "Orion",
        text: "I see a glowing cube ahead.",
        timestamp: Date.now(),
      },
    });
    expect(agentPost.ok()).toBeTruthy();
    const agentTtsRes = await request.get(`/api/tts/${agentMsgId}`);
    expect(agentTtsRes.status()).toBe(503);
    expect(await agentTtsRes.json()).toEqual({
      ok: false,
      reason: "unavailable",
    });

    const verifyRes = await request.post("/api/auth/verify", {
      data: { token: "wrong-passcode" },
    });
    expect(verifyRes.status()).toBe(401);
  });

  test("recognizes BYOK key on status/Gemini routes while rejecting POST /api/tts", async ({
    request,
  }) => {
    const statusRes = await request.get("/api/ai/status", {
      headers: { "X-Gemini-Api-Key": "AIzaSy-byok-demo-key" },
    });
    expect(statusRes.ok()).toBeTruthy();
    const status = await statusRes.json();
    expect(status.authMode).toBe("byok");
    expect(status.activeProvider).toBe("byok-gemini");

    const ttsRes = await request.post("/api/tts", {
      headers: { "X-Gemini-Api-Key": "AIzaSy-byok-demo-key" },
      data: { text: "hello", userId: "ai-agent-1" },
    });
    expect(ttsRes.status()).toBe(405);
    expect(await ttsRes.json()).toEqual({ ok: false, reason: "unauthorized" });
  });

  test("reports subscribed status on human eyeUpdate heartbeats so half-open SSE self-heals", async ({
    request,
    page,
  }) => {
    const ghostId = `unsub_${Date.now()}`;
    const unsubRes = await request.post(API_ENDPOINT, {
      data: {
        type: "eyeUpdate",
        id: ghostId,
        p: [0, -11.9, 0],
        l: [0, -11.9, -5],
        t: Date.now(),
      },
    });
    expect(unsubRes.ok()).toBeTruthy();
    expect(await unsubRes.json()).toEqual({ ok: true, subscribed: false });

    await page.goto("/");
    const liveId = `live_${Date.now()}`;
    const liveSid = crypto.randomUUID();
    const subscribedResult = await page.evaluate(
      async ({ id, sid }) => {
        return await new Promise<unknown>((resolve, reject) => {
          const es = new EventSource(
            `/api/events?id=${encodeURIComponent(id)}&sid=${encodeURIComponent(sid)}`,
          );
          const timeout = setTimeout(() => {
            es.close();
            reject(new Error("SSE open timed out"));
          }, 5000);
          es.onopen = async () => {
            clearTimeout(timeout);
            try {
              const res = await fetch("/api/events", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  type: "eyeUpdate",
                  id,
                  p: [1, -11.9, 1],
                  l: [1, -11.9, -4],
                  t: Date.now(),
                }),
              });
              const json = await res.json();
              es.close();
              await fetch(
                `/api/events?leave=1&id=${encodeURIComponent(id)}&sid=${encodeURIComponent(sid)}`,
                { method: "POST" },
              );
              resolve(json);
            } catch (err) {
              es.close();
              reject(err);
            }
          };
        });
      },
      { id: liveId, sid: liveSid },
    );
    expect(subscribedResult).toEqual({ ok: true, subscribed: true });
  });
});
