import { describe, expect, it, vi } from "vitest";

import { AudioPlaybackQueue, type AudioPlayerAdapter } from "./audioQueue";

const createFakeAdapter = () => {
  let activeHandlers: { onEnded: () => void; onError: () => void } | null =
    null;
  let shouldReject = false;
  const played: string[] = [];

  const adapter: AudioPlayerAdapter = {
    unlock: vi.fn(),
    stop: vi.fn(() => {
      activeHandlers = null;
    }),
    play: vi.fn(async (src, handlers) => {
      played.push(src);
      if (shouldReject) throw new Error("NotAllowedError");
      activeHandlers = handlers;
    }),
    updateListenerPose: vi.fn(),
    updateSourcePosition: vi.fn(),
  };

  return {
    adapter,
    played,
    setReject: (val: boolean) => {
      shouldReject = val;
    },
    finishCurrent: () => activeHandlers?.onEnded(),
    failCurrent: () => activeHandlers?.onError(),
  };
};

describe("AudioPlaybackQueue", () => {
  it("plays queued utterances strictly sequentially without overlapping", async () => {
    const fake = createFakeAdapter();
    const queue = new AudioPlaybackQueue(fake.adapter);
    const events: string[] = [];

    queue.enqueue({
      id: "m1",
      src: "blob:m1",
      onStart: () => events.push("start:m1"),
      onEnd: () => events.push("end:m1"),
    });
    queue.enqueue({
      id: "m2",
      src: "blob:m2",
      onStart: () => events.push("start:m2"),
      onEnd: () => events.push("end:m2"),
    });

    await Promise.resolve();
    expect(fake.played).toEqual(["blob:m1"]);
    expect(queue.getActiveId()).toBe("m1");

    fake.finishCurrent();
    await Promise.resolve();
    expect(fake.played).toEqual(["blob:m1", "blob:m2"]);
    expect(queue.getActiveId()).toBe("m2");

    fake.finishCurrent();
    expect(queue.getActiveId()).toBeNull();
    expect(events).toEqual(["start:m1", "end:m1", "start:m2", "end:m2"]);
  });

  it("drops oldest pending items when backlog exceeds 3 live clips", async () => {
    const fake = createFakeAdapter();
    const queue = new AudioPlaybackQueue(fake.adapter);
    const cancelled: string[] = [];

    for (const id of ["m1", "m2", "m3", "m4", "m5"]) {
      queue.enqueue({
        id,
        src: `blob:${id}`,
        onCancelled: () => cancelled.push(id),
      });
    }

    await Promise.resolve();
    expect(queue.getActiveId()).toBe("m1");
    expect(cancelled).toEqual(["m2"]);
  });

  it("interrupts current audio immediately on playNow and stopAll", async () => {
    const fake = createFakeAdapter();
    const queue = new AudioPlaybackQueue(fake.adapter);
    const cancelled: string[] = [];

    queue.enqueue({
      id: "m1",
      src: "blob:m1",
      onCancelled: () => cancelled.push("m1"),
    });
    await Promise.resolve();

    queue.playNow({ id: "manual", src: "blob:manual" });
    await Promise.resolve();
    expect(cancelled).toEqual(["m1"]);
    expect(queue.getActiveId()).toBe("manual");

    queue.stopAll();
    expect(queue.getActiveId()).toBeNull();
  });

  it("reports autoplay block and advances to next item cleanly", async () => {
    const fake = createFakeAdapter();
    fake.setReject(true);
    const queue = new AudioPlaybackQueue(fake.adapter);
    const blocked = vi.fn();

    queue.enqueue({ id: "m1", src: "blob:m1", onBlocked: blocked });
    await Promise.resolve();
    await Promise.resolve();

    expect(blocked).toHaveBeenCalledTimes(1);
    expect(queue.getActiveId()).toBeNull();
  });

  it("recovers via the stall watchdog if an active audio element never fires ended", async () => {
    vi.useFakeTimers();
    try {
      const fake = createFakeAdapter();
      const queue = new AudioPlaybackQueue(fake.adapter, 1000);
      const ended: string[] = [];

      queue.enqueue({
        id: "stalled",
        src: "blob:stalled",
        onEnd: () => ended.push("stalled"),
      });
      queue.enqueue({
        id: "next",
        src: "blob:next",
        onEnd: () => ended.push("next"),
      });

      await Promise.resolve();
      expect(queue.getActiveId()).toBe("stalled");

      vi.advanceTimersByTime(1000);
      await Promise.resolve();

      expect(ended).toEqual(["stalled"]);
      expect(queue.getActiveId()).toBe("next");
      expect(fake.played).toEqual(["blob:stalled", "blob:next"]);

      fake.finishCurrent();
      expect(queue.getActiveId()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tracks the active speakerId and forwards 3D spatial pose updates", async () => {
    const fake = createFakeAdapter();
    const queue = new AudioPlaybackQueue(fake.adapter);

    queue.enqueue({ id: "m1", src: "blob:m1", speakerId: "ai-agent-1" });
    queue.enqueue({ id: "m2", src: "blob:m2", speakerId: "ai-agent-3" });
    await Promise.resolve();

    expect(queue.getActiveSpeakerId()).toBe("ai-agent-1");
    queue.updateListenerPose([10, -11.9, 40], [0, 0, -1]);
    queue.updateSourcePosition([24, -11.9, 14]);
    expect(fake.adapter.updateListenerPose).toHaveBeenCalledWith(
      [10, -11.9, 40],
      [0, 0, -1],
      undefined,
    );
    expect(fake.adapter.updateSourcePosition).toHaveBeenCalledWith([
      24, -11.9, 14,
    ]);

    fake.finishCurrent();
    await Promise.resolve();
    expect(queue.getActiveSpeakerId()).toBe("ai-agent-3");

    fake.finishCurrent();
    expect(queue.getActiveSpeakerId()).toBeNull();
  });

  it("cancels registered external speech hooks on stopAll, playNow, and queued playback", async () => {
    const fake = createFakeAdapter();
    const queue = new AudioPlaybackQueue(fake.adapter);
    const stopExternal = vi.fn();
    const unregister = queue.registerExternalStop(stopExternal);

    queue.stopAll();
    expect(stopExternal).toHaveBeenCalledTimes(1);

    queue.enqueue({ id: "m1", src: "blob:m1" });
    await Promise.resolve();
    expect(stopExternal).toHaveBeenCalledTimes(2);

    queue.playNow({ id: "m2", src: "blob:m2" });
    await Promise.resolve();
    // playNow calls stopAll + pump, both clearing external speech cleanly.
    expect(stopExternal.mock.calls.length).toBeGreaterThanOrEqual(3);

    const callsBeforeUnregister = stopExternal.mock.calls.length;
    unregister();
    queue.stopAll();
    expect(stopExternal).toHaveBeenCalledTimes(callsBeforeUnregister);
  });
});
