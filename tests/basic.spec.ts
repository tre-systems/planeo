import { test, expect, Page } from "@playwright/test";

const pollForCondition = async (
  page: Page,
  conditionFn: () => Promise<boolean>,
  timeout = 10000,
  pollInterval = 100,
) => {
  const startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    if (await conditionFn()) {
      return true;
    }
    await page.waitForTimeout(pollInterval);
  }
  return false;
};

test.describe("Multi-User Event Synchronization", () => {
  let page1: Page;
  let page2: Page;

  test.beforeEach(async ({ browser }) => {
    const context1 = await browser.newContext();
    const context2 = await browser.newContext();
    page1 = await context1.newPage();
    page2 = await context2.newPage();

    await page1.goto("/");
    await page2.goto("/");
    await expect(page1).toHaveTitle(/Planeo/);
    await expect(page2).toHaveTitle(/Planeo/);
  });

  test.afterEach(async () => {
    for (const page of [page1, page2]) {
      if (!page.isClosed()) {
        const closed = page
          .waitForEvent("close", { timeout: 5_000 })
          .catch(() => {});
        await page.close({ runBeforeUnload: true }).catch(() => {});
        await closed;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      await page
        .context()
        .close()
        .catch(() => {});
    }
  });

  test("synchronizes eye updates between two users", async ({ request }) => {
    const user1EyeId = "user1-eye-test";
    const user1EyePos: [number, number, number] = [10, 20, 30];

    // Allow page2 a moment to fully initialize its event listeners
    await page2.waitForTimeout(500);

    // User 1 posts a eye update
    const postData = {
      type: "eyeUpdate",
      id: user1EyeId,
      p: user1EyePos,
      t: Date.now(),
    };
    const postResponse = await request.post("/api/events", { data: postData });
    expect(postResponse.ok()).toBeTruthy();

    // User 2 verifies receiving the eye update
    const receivedOnPage2 = await pollForCondition(page2, async () => {
      const eyeData = await page2.evaluate((id) => {
        const storeState = window.__rawEyeEventStore?.getState();
        return storeState?.eyes?.[id];
      }, user1EyeId);
      return JSON.stringify(eyeData?.p) === JSON.stringify(user1EyePos);
    });
    expect(receivedOnPage2).toBe(true);
  });
});

test("has title and receives initial event data", async ({ page, request }) => {
  const postData = {
    type: "eyeUpdate",
    id: "test-eye",
    p: [1, 2, 3],
    t: Date.now(),
  };
  const postResponse = await request.post("/api/events", { data: postData });
  expect(postResponse.ok()).toBeTruthy();

  await page.goto("/");
  await expect(page).toHaveTitle(/Planeo/);

  const received = await pollForCondition(
    page,
    async () => {
      const eyeData = await page.evaluate(() => {
        const storeState = window.__rawEyeEventStore?.getState();
        return storeState?.eyes?.["test-eye"];
      });
      return JSON.stringify(eyeData?.p) === JSON.stringify([1, 2, 3]);
    },
    10000,
  );
  expect(received).toBe(true);
});

test("keeps Voice Cap / Muted state synced across HUD and Chat and avoids misleading Replay on capped clips", async ({
  page,
  request,
}) => {
  test.slow();

  // Serve deterministic capped /api/ai/status responses so the test exercises
  // the real fetchAiStatus -> applyStatus pipeline without racing initial load
  // or triggering offline /api/ai/decision loops.
  let currentBudget = {
    aiHourly: 12,
    aiHourlyLimit: 200,
    aiDaily: 50,
    aiDailyLimit: 400,
    aiNeuronsDaily: 7300,
    aiNeuronsDailyLimit: 8500,
    ttsHourly: 10,
    ttsHourlyLimit: 100,
    ttsDaily: 40,
    ttsDailyLimit: 200,
  };
  await page.route("**/api/ai/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authMode: "free-tier",
        requiresAuth: false,
        publicFreeTier: true,
        serverAiConfigured: false,
        serverTtsConfigured: true,
        activeProvider: "none",
        activeModel: "",
        ttsModel: "@cf/deepgram/aura-1",
        budget: currentBudget,
      }),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: /Click to Start/i }).click();
  await expect(page.locator("canvas")).toBeVisible({ timeout: 20_000 });
  // Wait for initial WebGL + Rapier + Troika scene boot to finish rendering
  // before interacting with HUD controls so SwiftShader startup never starves clicks.
  await expect(page.locator('img[alt="View from Orion"]')).toBeVisible({
    timeout: 20_000,
  });

  // Open Shared Chat so both bottom status bar and chat header voice buttons
  // are visible simultaneously.
  await page.getByRole("button", { name: /Open chat/i }).click();
  await expect(
    page.getByRole("heading", { name: "Shared Chat" }),
  ).toBeVisible();

  const statusVoiceBtn = page.locator(".status-bar button", {
    hasText: /Voice On|Voice Cap|Muted/,
  });
  const chatVoiceBtn = page.locator(".chat-header-actions button", {
    hasText: /Voice On|Voice Cap|Muted/,
  });

  await expect(statusVoiceBtn).toHaveText("Voice Cap", { timeout: 10_000 });
  await expect(chatVoiceBtn).toHaveText("Voice Cap", { timeout: 10_000 });
  await expect(statusVoiceBtn).toHaveAttribute("aria-pressed", "true");
  await expect(chatVoiceBtn).toHaveAttribute("aria-pressed", "true");
  const dailyTitle = await statusVoiceBtn.getAttribute("title");
  expect(dailyTitle).toContain("Daily voice slice");
  expect(dailyTitle).toContain("00:00 UTC");
  await expect(chatVoiceBtn).toHaveAttribute("title", dailyTitle!);

  // Toggle Voice Cap -> Muted -> back: both buttons must return to Voice Cap.
  await statusVoiceBtn.click();
  await expect(statusVoiceBtn).toHaveText("Muted", { timeout: 10_000 });
  await expect(chatVoiceBtn).toHaveText("Muted", { timeout: 10_000 });
  await expect(statusVoiceBtn).toHaveAttribute("aria-pressed", "false");
  await expect(chatVoiceBtn).toHaveAttribute("aria-pressed", "false");

  await chatVoiceBtn.click();
  await expect(statusVoiceBtn).toHaveText("Voice Cap", { timeout: 10_000 });
  await expect(chatVoiceBtn).toHaveText("Voice Cap", { timeout: 10_000 });
  await expect(statusVoiceBtn).toHaveAttribute("aria-pressed", "true");
  await expect(chatVoiceBtn).toHaveAttribute("aria-pressed", "true");

  // Switching to hourly clip cap updates both tooltips cleanly.
  currentBudget = {
    ...currentBudget,
    aiNeuronsDaily: 500,
    ttsHourly: 100,
    ttsDaily: 100,
  };
  await page.evaluate((budget) => {
    window.__aiControlStore?.setState({ budget });
  }, currentBudget);
  await expect(statusVoiceBtn).toHaveAttribute(
    "title",
    /Hourly voice clip cap/,
    { timeout: 10_000 },
  );
  const hourlyTitle = await statusVoiceBtn.getAttribute("title");
  expect(hourlyTitle).toContain("Hourly voice clip cap");
  expect(hourlyTitle).not.toContain("00:00 UTC");
  await expect(chatVoiceBtn).toHaveAttribute("title", hourlyTitle!);

  // Stub browser speechSynthesis to simulate a silent no-op (fires onend
  // without onstart) and post an uncached AI message. Clicking ▶ Voice must
  // probe `/api/tts/:id?cachedOnly=1` (returning 429) and transition honestly
  // to `Voice cap` rather than falsely claiming `↻ Replay`.
  await page.evaluate(() => {
    const fakeSynth = {
      cancel: () => {},
      speak: (utterance: SpeechSynthesisUtterance) => {
        setTimeout(() => utterance.onend?.(new Event("end") as never), 20);
      },
    };
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: fakeSynth,
    });
  });

  const msgId = crypto.randomUUID();
  const text = `Voice cap check ${Date.now()}`;
  const ttsRequests: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes(`/api/tts/${msgId}`)) {
      ttsRequests.push(req.url());
    }
  });

  const postRes = await request.post("/api/events", {
    data: {
      type: "chatMessage",
      id: msgId,
      userId: "ai-agent-1",
      name: "Orion",
      text,
      timestamp: Date.now(),
    },
  });
  expect(postRes.ok()).toBeTruthy();

  const messageCard = page.locator("article.chat-msg", { hasText: text });
  await expect(messageCard).toBeVisible({ timeout: 10_000 });
  const speechBtn = messageCard.locator("button.speech-btn");
  await expect(speechBtn).toHaveText("▶ Voice");

  await speechBtn.click();
  await expect(speechBtn).toHaveText("Voice cap", { timeout: 10_000 });
  expect(ttsRequests.some((url) => url.includes("cachedOnly=1"))).toBe(true);

  // When browser speechSynthesis genuinely starts and completes on a capped
  // message, the button honestly renders `↻ Local` instead of `↻ Replay`.
  await page.evaluate(() => {
    const workingSynth = {
      cancel: () => {},
      speak: (utterance: SpeechSynthesisUtterance) => {
        setTimeout(() => utterance.onstart?.(new Event("start") as never), 20);
        setTimeout(() => utterance.onend?.(new Event("end") as never), 60);
      },
    };
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: workingSynth,
    });
  });

  await speechBtn.click();
  await expect(speechBtn).toHaveText("↻ Local", { timeout: 10_000 });
});
