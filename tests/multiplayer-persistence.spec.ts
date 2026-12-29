import { test, expect, type BrowserContext, type Page } from "@playwright/test";

type Visitor = { context: BrowserContext; page: Page };

const activeVisitors: Visitor[] = [];

// Helper to open a fresh isolated browser context, visit Planeo, optionally
// enter a nickname, and click Start. Every opened visitor is tracked so
// `afterEach` always runs clean tab-close teardown even if an assertion fails.
const openVisitor = async (
  browser: import("@playwright/test").Browser,
  options: { nickname?: string; start?: boolean } = {},
): Promise<Visitor> => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const visitor: Visitor = { context, page };
  activeVisitors.push(visitor);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Planeo" })).toBeVisible({
    timeout: 15_000,
  });

  if (options.nickname) {
    await page.getByLabel(/Nickname/i).fill(options.nickname);
  }
  if (options.start !== false) {
    await page.getByRole("button", { name: /Click to Start/i }).click();
    await expect(page.locator("canvas")).toBeVisible({ timeout: 20_000 });
  }
  return visitor;
};

// Simulates a real user closing a browser tab: `page.close({ runBeforeUnload })`
// dispatches CDP Page.close and resolves immediately, so we wait for the page's
// `"close"` event (meaning beforeunload/pagehide finished queuing the leave
// beacon even on a busy software-WebGL frame) plus a brief flush before
// tearing down the BrowserContext's NetworkContext.
const closeVisitor = async (visitor: Visitor): Promise<void> => {
  const idx = activeVisitors.indexOf(visitor);
  if (idx !== -1) activeVisitors.splice(idx, 1);
  if (!visitor.page.isClosed()) {
    const closed = visitor.page
      .waitForEvent("close", { timeout: 8_000 })
      .catch(() => {});
    await visitor.page.close({ runBeforeUnload: true }).catch(() => {});
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await visitor.context.close().catch(() => {});
};

test.describe
  .serial("Multi-Viewer Presence, Handoff & World Persistence", () => {
  // Multi-context 3D WebGL + Rapier WASM tests need >30 s on 2-core CI runners.
  test.beforeEach(() => {
    test.slow();
  });

  test.afterEach(async () => {
    while (activeVisitors.length > 0) {
      const next = activeVisitors.shift();
      if (next) await closeVisitor(next);
    }
  });
  test("unstarted StartOverlay tab does not steal Host from an active visitor", async ({
    browser,
  }) => {
    const preStart = await openVisitor(browser, { start: false });
    const active = await openVisitor(browser, {
      nickname: "ActiveHost",
      start: true,
    });

    try {
      // Wait for ActiveHost's initial eyeUpdate to mark it active and promote it.
      await expect(active.page.locator(".status-pill")).toContainText(
        "· Host",
        { timeout: 10_000 },
      );

      // Verify hostId on both clients agrees on the active visitor.
      const [hostSeenByPreStart, hostSeenByActive] = await Promise.all([
        preStart.page.evaluate(
          () => window.__eventStore?.getState().hostId ?? null,
        ),
        active.page.evaluate(
          () => window.__eventStore?.getState().hostId ?? null,
        ),
      ]);
      expect(hostSeenByActive).toBeTruthy();
      expect(hostSeenByPreStart).toBe(hostSeenByActive);
    } finally {
      await closeVisitor(preStart);
      await closeVisitor(active);
    }
  });

  test("three simultaneous visitors see each other's eyeballs, nicknames, and online count", async ({
    browser,
  }) => {
    const host = await openVisitor(browser, { nickname: "HostOne" });
    await expect(host.page.locator(".status-pill")).toContainText("· Host", {
      timeout: 10_000,
    });

    const viewerA = await openVisitor(browser, { nickname: "ViewerTwo" });
    const viewerB = await openVisitor(browser, { nickname: "ViewerThree" });

    try {
      await expect(viewerA.page.locator(".status-pill")).toContainText(
        "· Viewer",
        { timeout: 10_000 },
      );
      await expect(viewerB.page.locator(".status-pill")).toContainText(
        "· Viewer",
        { timeout: 10_000 },
      );

      // All three should display an online count pill (>= 3 online; synthetic
      // eyes from earlier API specs may still be within the 30 s TTL window).
      for (const p of [host.page, viewerA.page, viewerB.page]) {
        await p.waitForFunction(
          () => {
            const text =
              document.querySelector(".status-pill")?.textContent ?? "";
            const m = text.match(/(\d+) online/);
            return Number(m?.[1] ?? 0) >= 3;
          },
          undefined,
          { timeout: 20_000 },
        );
      }

      // Verify each client's rendered eyesStore contains the OTHER two human
      // eyeballs by nickname plus persistent AI agents Orion and Nova.
      const waitForEyeNames = async (page: Page, expectedNames: string[]) => {
        await page.waitForFunction(
          (names) => {
            const managed = window.__eyesStore?.getState().managedEyes ?? {};
            const present = new Set(
              Object.values(managed)
                .filter((e) => e.status !== "disappearing")
                .map((e) => e.name),
            );
            return names.every((n) => present.has(n));
          },
          expectedNames,
          { timeout: 20_000 },
        );
      };

      await waitForEyeNames(host.page, [
        "ViewerTwo",
        "ViewerThree",
        "Orion",
        "Nova",
        "Vega",
      ]);
      await waitForEyeNames(viewerA.page, [
        "HostOne",
        "ViewerThree",
        "Orion",
        "Nova",
        "Vega",
      ]);
      await waitForEyeNames(viewerB.page, [
        "HostOne",
        "ViewerTwo",
        "Orion",
        "Nova",
        "Vega",
      ]);

      // Host moves forward briefly; viewers observe HostOne's eyeball moving.
      const beforeHostPos = await viewerA.page.evaluate(() => {
        const eyes = window.__rawEyeEventStore?.getState().eyes ?? {};
        const entry = Object.values(eyes).find((e) => e.name === "HostOne");
        return entry?.p ?? null;
      });
      expect(beforeHostPos).not.toBeNull();

      // Host holds W until viewers observe HostOne's eyeball moving (holding
      // during waitForFunction avoids fixed-duration flakiness under slow
      // software-WebGL frame rates on 2-core CI runners).
      await host.page.keyboard.down("w");
      try {
        await viewerA.page.waitForFunction(
          (prev) => {
            const eyes = window.__rawEyeEventStore?.getState().eyes ?? {};
            const entry = Object.values(eyes).find((e) => e.name === "HostOne");
            if (!entry?.p || !prev) return false;
            return (
              Math.hypot(
                entry.p[0] - prev[0],
                entry.p[1] - prev[1],
                entry.p[2] - prev[2],
              ) > 0.3
            );
          },
          beforeHostPos,
          { timeout: 15_000 },
        );
      } finally {
        await host.page.keyboard.up("w");
      }

      // Host renders live agent POV thumbnails (which include Layer-1 avatar).
      await expect(host.page.locator('img[alt="View from Orion"]')).toBeVisible(
        { timeout: 20_000 },
      );
      await expect(host.page.locator('img[alt="View from Nova"]')).toBeVisible({
        timeout: 20_000,
      });
      await expect(host.page.locator('img[alt="View from Vega"]')).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      await closeVisitor(host);
      await closeVisitor(viewerA);
      await closeVisitor(viewerB);
    }
  });

  test("clean disconnect immediately removes departed eyeball via eyeLeave and hands off Host with box state", async ({
    browser,
    request,
  }) => {
    const alpha = await openVisitor(browser, { nickname: "Alpha" });
    await expect(alpha.page.locator(".status-pill")).toContainText("· Host", {
      timeout: 10_000,
    });
    const beta = await openVisitor(browser, { nickname: "Beta" });
    const gamma = await openVisitor(browser, { nickname: "Gamma" });

    try {
      await beta.page.waitForFunction(
        () => {
          const eyes = window.__rawEyeEventStore?.getState().eyes ?? {};
          const names = new Set(Object.values(eyes).map((e) => e.name));
          const text =
            document.querySelector(".status-pill")?.textContent ?? "";
          const m = text.match(/(\d+) online/);
          return (
            names.has("Alpha") && names.has("Gamma") && Number(m?.[1] ?? 0) >= 3
          );
        },
        undefined,
        { timeout: 10_000 },
      );
      const countBeforeLeave = await beta.page.evaluate(() => {
        const text = document.querySelector(".status-pill")?.textContent ?? "";
        const m = text.match(/(\d+) online/);
        return Number(m?.[1] ?? 0);
      });
      expect(countBeforeLeave).toBeGreaterThanOrEqual(3);

      // A separate WebSocket cannot spoof Gamma's clientId to hijack Gamma's eyeball.
      const gammaId = await beta.page.evaluate(() => {
        const entries = Object.entries(
          window.__rawEyeEventStore?.getState().eyes ?? {},
        );
        return entries.find(([, eye]) => eye.name === "Gamma")?.[0] ?? "";
      });
      expect(gammaId).toBeTruthy();
      await beta.page.evaluate(async (spoofTargetId) => {
        await new Promise<void>((resolve) => {
          const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
          const ws = new WebSocket(
            `${proto}//${window.location.host}/api/events?id=imposter`,
          );
          ws.onopen = () => {
            ws.send(
              JSON.stringify({
                v: 1,
                type: "eyeUpdate",
                id: spoofTargetId,
                name: "Hijacked",
                p: [99, -11.9, 99],
                l: [99, -11.9, 94],
                t: Date.now(),
              }),
            );
            setTimeout(() => {
              ws.close(1000, "done");
              resolve();
            }, 150);
          };
          ws.onerror = () => resolve();
        });
      }, gammaId);
      await beta.page.waitForTimeout(200);
      expect(
        await beta.page.evaluate(
          (id) => window.__rawEyeEventStore?.getState().eyes?.[id]?.name,
          gammaId,
        ),
      ).toBe("Gamma");

      // Disconnect Gamma -> Beta should drop Gamma immediately (far under 30 s)
      // and decrement the online count.
      await closeVisitor(gamma);
      await beta.page.waitForFunction(
        () => {
          const eyes = window.__rawEyeEventStore?.getState().eyes ?? {};
          return !Object.values(eyes).some((e) => e.name === "Gamma");
        },
        undefined,
        { timeout: 8_000 },
      );
      await beta.page.waitForFunction(
        (prevCount) => {
          const text =
            document.querySelector(".status-pill")?.textContent ?? "";
          const m = text.match(/(\d+) online/);
          const current = m ? Number(m[1]) : 1;
          return current < prevCount;
        },
        countBeforeLeave,
        { timeout: 8_000 },
      );

      // Wait for Alpha's dynamic box_1 to settle on the floor (y ≈ -12.45) so
      // Alpha's falling Rapier body won't overwrite the pushed handoff pose.
      await beta.page.waitForFunction(
        () => {
          const b = window.__boxStore?.getState().boxes.get("box_1");
          return Boolean(b && b.targetP.y < -10);
        },
        undefined,
        { timeout: 15_000 },
      );
      await beta.page.waitForTimeout(400);

      // Push box_1 to a distinct resting-floor pose + velocity right before
      // Host handoff so Beta inherits it seamlessly via the `host` snapshot.
      const pushedPos: [number, number, number] = [12, -12.45, -35];
      const pushRes = await request.post("/api/events", {
        data: {
          type: "boxUpdate",
          id: "box_1",
          p: pushedPos,
          o: [0, 0.4, 0],
          lv: [1.5, 0, -2.0],
          av: [0, 0.2, 0],
        },
      });
      expect(pushRes.ok()).toBeTruthy();

      // Confirm Beta received box_1's pushed target position.
      await beta.page.waitForFunction(
        (expected) => {
          const b = window.__boxStore?.getState().boxes.get("box_1");
          if (!b) return false;
          return (
            Math.abs(b.targetP.x - expected[0]) < 0.2 &&
            Math.abs(b.targetP.z - expected[2]) < 0.2
          );
        },
        pushedPos,
        { timeout: 8_000 },
      );

      // Disconnect Host (Alpha) -> Beta is promoted to Host immediately,
      // Alpha's eyeball vanishes immediately, and box_1 retains its pushed pose.
      await closeVisitor(alpha);
      await expect(beta.page.locator(".status-pill")).toContainText("· Host", {
        timeout: 10_000,
      });
      await beta.page.waitForFunction(
        () => {
          const eyes = window.__rawEyeEventStore?.getState().eyes ?? {};
          return !Object.values(eyes).some((e) => e.name === "Alpha");
        },
        undefined,
        { timeout: 8_000 },
      );

      const boxAfterHandoff = await beta.page.evaluate(() => {
        const b = window.__boxStore?.getState().boxes.get("box_1");
        return b ? [b.targetP.x, b.targetP.y, b.targetP.z] : null;
      });
      expect(boxAfterHandoff).not.toBeNull();
      // box_1 was pushed to [12, -12.45, -35] (far from its initial [-30, 5, -20]
      // spawn) with velocity [1.5, 0, -2.0], so seamless velocity handoff lets
      // it keep gliding along (+x, -z) instead of freezing or snapping back.
      expect(boxAfterHandoff![0]).toBeGreaterThanOrEqual(pushedPos[0] - 0.5);
      expect(boxAfterHandoff![0]).toBeLessThan(pushedPos[0] + 25);
      expect(boxAfterHandoff![2]).toBeLessThanOrEqual(pushedPos[2] + 0.5);
      expect(boxAfterHandoff![2]).toBeGreaterThan(pushedPos[2] - 30);
    } finally {
      await closeVisitor(alpha);
      await closeVisitor(beta);
      await closeVisitor(gamma);
    }
  });

  test("world state (boxes, AI agent positions, and recent chat) persists across full room drain", async ({
    browser,
    request,
  }) => {
    const persistedBoxPos: [number, number, number] = [42, -12.45, -48];
    const persistedOrionPos: [number, number, number] = [33, -11.9, -14];
    const persistedMessageText = `Persist check ${Date.now()}`;

    // Session 1 sends a chat message as "Explorer", then closes so the room
    // drains cleanly to zero subscribers (with no active Host physics loop
    // racing the external box update).
    const first = await openVisitor(browser, { nickname: "Explorer" });
    await expect(first.page.locator(".status-pill")).toContainText("· Host", {
      timeout: 15_000,
    });

    await first.page.getByRole("button", { name: /Open chat/i }).click();
    await first.page
      .locator(".chat-panel input.chat-input")
      .fill(persistedMessageText);
    await first.page.locator(".chat-panel button.chat-send-btn").click();
    await expect(first.page.locator(".chat-messages")).toContainText(
      persistedMessageText,
    );

    // Wait briefly for chat POST to commit in EventHub, then drain the room.
    await first.page.waitForTimeout(400);
    await closeVisitor(first);

    // Persist a settled box pose and Orion position while the room is empty
    // (verifies DO SQLite persistence + replay when no Host is connected).
    expect(
      (
        await request.post("/api/events", {
          data: {
            type: "boxUpdate",
            id: "box_2",
            p: persistedBoxPos,
            o: [0, 0.25, 0],
            lv: [0, 0, 0],
            av: [0, 0, 0],
          },
        })
      ).ok(),
    ).toBeTruthy();

    expect(
      (
        await request.post("/api/events", {
          data: {
            type: "eyeUpdate",
            id: "ai-agent-1",
            name: "Orion",
            p: persistedOrionPos,
            l: [33, -11.9, -24],
            t: Date.now(),
          },
        })
      ).ok(),
    ).toBeTruthy();

    expect(
      (
        await request.post("/api/events", {
          data: {
            type: "agentMemory",
            agentId: "ai-agent-1",
            memory: {
              lastActions: [
                { type: "move", direction: "forward", distance: 2 },
              ],
              totalDecisions: 4,
              evictedMovesForward: 1,
              evictedMovesBackward: 0,
              evictedTurnsLeft: 0,
              evictedTurnsRight: 0,
              evictedIdle: 0,
              minX: 10,
              maxX: 33,
              minZ: -14,
              maxZ: 5,
              notes: ["Found the blue cube painting near center"],
            },
          },
        })
      ).ok(),
    ).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 400));

    // Session 2 joins the previously emptied world and must receive persisted
    // cube pose, persisted Orion position, persisted Orion memory, and chat.
    const lateJoiner = await openVisitor(browser, { nickname: "LateJoiner" });
    try {
      await lateJoiner.page.waitForFunction(
        () => {
          const mem =
            window.__agentMemoryStore?.getState().memories["ai-agent-1"];
          return Boolean(
            mem &&
            mem.totalDecisions >= 4 &&
            mem.notes.includes("Found the blue cube painting near center"),
          );
        },
        undefined,
        { timeout: 15_000 },
      );
      await lateJoiner.page.waitForFunction(
        (expectedBox) => {
          const b = window.__boxStore?.getState().boxes.get("box_2");
          if (!b) return false;
          return (
            Math.abs(b.targetP.x - expectedBox[0]) < 1.5 &&
            Math.abs(b.targetP.z - expectedBox[2]) < 1.5
          );
        },
        persistedBoxPos,
        { timeout: 15_000 },
      );

      await lateJoiner.page.waitForFunction(
        (expectedOrion) => {
          const orion =
            window.__rawEyeEventStore?.getState().eyes?.["ai-agent-1"];
          if (!orion?.p) return false;
          return (
            Math.abs(orion.p[0] - expectedOrion[0]) < 0.5 &&
            Math.abs(orion.p[2] - expectedOrion[2]) < 0.5
          );
        },
        persistedOrionPos,
        { timeout: 15_000 },
      );

      await lateJoiner.page.getByRole("button", { name: /Open chat/i }).click();
      await expect(lateJoiner.page.locator(".chat-messages")).toContainText(
        persistedMessageText,
        { timeout: 10_000 },
      );
      // Sender's custom nickname ("Explorer") is preserved in replayed chat.
      await expect(lateJoiner.page.locator(".chat-messages")).toContainText(
        "Explorer",
      );
    } finally {
      await closeVisitor(lateJoiner);
    }
  });

  test("reconnect re-announces eyeball immediately and deduplicates replayed chat", async ({
    browser,
  }) => {
    const watcher = await openVisitor(browser, { nickname: "Watcher" });
    const flaky = await openVisitor(browser, { nickname: "Flaky" });

    try {
      // Watcher sees Flaky initially.
      await watcher.page.waitForFunction(
        () =>
          Object.values(window.__rawEyeEventStore?.getState().eyes ?? {}).some(
            (e) => e.name === "Flaky",
          ),
        undefined,
        { timeout: 10_000 },
      );

      // Capture Flaky's client id from Watcher's rawEyeEventStore.
      const flakyId = await watcher.page.evaluate(() => {
        const entries = Object.entries(
          window.__rawEyeEventStore?.getState().eyes ?? {},
        );
        return entries.find(([, eye]) => eye.name === "Flaky")?.[0] ?? null;
      });
      expect(flakyId).toBeTruthy();

      // Simulate Flaky dropping its SSE connection.
      await flaky.page.evaluate(() => {
        window.__eventStore?.getState().disconnect();
      });

      // Watcher immediately drops Flaky on eyeLeave.
      await watcher.page.waitForFunction(
        (id) => !window.__rawEyeEventStore?.getState().eyes?.[id!],
        flakyId,
        { timeout: 5_000 },
      );

      // Reconnect Flaky with the exact same client id.
      await flaky.page.evaluate((id) => {
        window.__eventStore?.getState().connect(id!);
      }, flakyId);

      // Watcher sees Flaky reappear immediately (not waiting 20 s!).
      await watcher.page.waitForFunction(
        (id) => Boolean(window.__rawEyeEventStore?.getState().eyes?.[id!]),
        flakyId,
        { timeout: 5_000 },
      );

      // Verify Flaky has zero duplicate chat message ids after replay.
      const dupCheck = await flaky.page.evaluate(() => {
        const msgs = window.__communicationStore?.getState().messages ?? [];
        const uniqueIds = new Set(msgs.map((m) => m.id));
        return { total: msgs.length, unique: uniqueIds.size };
      });
      expect(dupCheck.total).toBe(dupCheck.unique);
    } finally {
      await closeVisitor(watcher);
      await closeVisitor(flaky);
    }
  });

  test("paused or idle Host automatically yields Host role to an active foreground Viewer", async ({
    browser,
  }) => {
    const first = await openVisitor(browser, { nickname: "IdleHost" });
    await expect(first.page.locator(".status-pill")).toContainText("· Host", {
      timeout: 10_000,
    });
    const second = await openVisitor(browser, { nickname: "ActiveViewer" });
    await expect(second.page.locator(".status-pill")).toContainText(
      "· Viewer",
      { timeout: 10_000 },
    );

    try {
      // Simulate first visitor hitting idle-pause -> sends hostStatus { aiReady: false }.
      await first.page.evaluate(() => {
        window.__aiControlStore?.setState({ isIdlePaused: true });
      });

      // Second (active, foreground) visitor is immediately promoted to Host!
      await expect(second.page.locator(".status-pill")).toContainText(
        "· Host",
        { timeout: 10_000 },
      );
      await expect(first.page.locator(".status-pill")).toContainText(
        "· Viewer",
        { timeout: 10_000 },
      );
    } finally {
      await closeVisitor(first);
      await closeVisitor(second);
    }
  });
});
