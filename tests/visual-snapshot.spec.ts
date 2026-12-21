import { test, expect } from "@playwright/test";

test.describe("Visual Snapshots", () => {
  // 3D WebGL + software SwiftShader screenshots need >30 s on 2-core CI runners.
  test.beforeEach(() => {
    test.slow();
  });

  test.afterEach(async ({ page }) => {
    if (!page.isClosed()) {
      const closed = page
        .waitForEvent("close", { timeout: 5_000 })
        .catch(() => {});
      await page.close({ runBeforeUnload: true }).catch(() => {});
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  });

  test("captures desktop entry and live world screenshots", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Planeo" })).toBeVisible();

    await page.screenshot({
      path: "test-results/entry-desktop.png",
      fullPage: true,
    });

    // Click the start overlay to reveal the canvas
    await page.locator("text=Click to Start").click();
    await page.waitForTimeout(3000);

    // Voice is enabled by default and desktop viewports never show touch arrows.
    await expect(
      page.getByRole("button", { name: /Mute agent voices/i }),
    ).toBeVisible();
    await expect(page.locator(".touch-controls")).toBeHidden();

    // Dragging across the 3D canvas rotates the camera smoothly (drag right then back to center).
    const box = await page.locator("canvas").boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(
      box!.x + box!.width * 0.5,
      box!.y + box!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.38,
      box!.y + box!.height * 0.5,
      { steps: 5 },
    );
    await page.mouse.move(
      box!.x + box!.width * 0.5,
      box!.y + box!.height * 0.5,
      { steps: 5 },
    );
    await page.mouse.up();
    await page.waitForTimeout(250);

    // A live AI message while chat is collapsed shows the live captions pill
    // (and clicking it opens Shared Chat).
    const postVegaCaption = async (label: string) => {
      const text = `${label} ${Date.now()}`;
      const res = await page.request.post("/api/events", {
        data: {
          type: "chatMessage",
          id: crypto.randomUUID(),
          userId: "ai-agent-3",
          name: "Vega",
          text,
          timestamp: Date.now(),
        },
      });
      expect(res.ok()).toBeTruthy();
      return text;
    };

    const liveCaptionText = await postVegaCaption("Vega live caption check");
    const captionPill = page.locator(".live-captions-pill");
    await expect(captionPill).toBeVisible({ timeout: 8_000 });
    await expect(captionPill).toContainText("Vega");
    await expect(captionPill).toContainText(liveCaptionText);

    // Diagnostic artifact only — test-results/ is gitignored. (The committed
    // screenshots/ folder holds the README image; tests must not rewrite it.)
    await page.screenshot({
      path: "test-results/loaded.png",
      fullPage: true,
    });

    // Software WebGL full-page screenshots on 2-core CI runners can outlive the
    // caption auto-dismiss timer, so post a fresh Vega line right before
    // clicking to guarantee a full display window with no detach race.
    const clickCaptionText = await postVegaCaption("Vega open chat check");
    await expect(captionPill).toContainText(clickCaptionText, {
      timeout: 8_000,
    });

    // Clicking the live captions pill opens the Shared Chat drawer directly.
    await captionPill.click();
    await expect(
      page.getByRole("heading", { name: "Shared Chat" }),
    ).toBeVisible();
    await expect(captionPill).toBeHidden();
    await page.screenshot({
      path: "test-results/loaded-chat-desktop.png",
      fullPage: true,
    });

    // The simplified HUD omits the old Key/BYOK button and supports click-to-glide on POV cards.
    await expect(page.getByRole("button", { name: /^Key$/i })).toHaveCount(0);
    await page.getByRole("button", { name: /Close chat/i }).click();
    await page
      .getByRole("button", { name: /Glide camera over to Vega/i })
      .click();
    await page.waitForTimeout(300);

    const canvas = page.locator("canvas");
    await expect(canvas).toBeVisible();
  });

  test("captures mobile entry, live HUD, and chat drawer screenshots", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Planeo" })).toBeVisible();
    await page.screenshot({
      path: "test-results/entry-mobile.png",
      fullPage: true,
    });

    await page.locator("text=Click to Start").click();
    await page.waitForTimeout(2500);
    // Narrow non-touch viewports (fine pointer) must also keep touch arrows hidden.
    await expect(page.locator(".touch-controls")).toBeHidden();
    await page.screenshot({
      path: "test-results/loaded-mobile.png",
      fullPage: true,
    });

    await page.getByRole("button", { name: /Open chat/i }).click();
    await expect(
      page.getByRole("heading", { name: "Shared Chat" }),
    ).toBeVisible();
    await page.screenshot({
      path: "test-results/loaded-chat-mobile.png",
      fullPage: true,
    });

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(hasHorizontalOverflow).toBe(false);
  });
});
