import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { areVec3sEqual, roundArray, roundVec3, throttle } from "./utils";

describe("rounding and vec3 equality", () => {
  it("rounds numbers to 2 decimal places", () => {
    expect(roundArray([1.234, -5.678, 0])).toEqual([1.23, -5.68, 0]);
    expect(roundVec3([1.006, 2.333, 3.999])).toEqual([1.01, 2.33, 4]);
  });

  it("compares vec3 values with epsilon and NaN semantics", () => {
    expect(areVec3sEqual(undefined, [0, 0, 0])).toBe(false);
    expect(areVec3sEqual([1, 2, 3], [1, 2, 3.0005])).toBe(true);
    expect(areVec3sEqual([1, 2, 3], [1, 2, 3.01])).toBe(false);
    expect(areVec3sEqual([NaN, 0, 0], [NaN, 0, 0])).toBe(true);
    expect(areVec3sEqual([NaN, 0, 0], [0, 0, 0])).toBe(false);
  });
});

describe("throttle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("executes immediately on the leading edge and runs the latest trailing call", async () => {
    const fn = vi.fn(async (value: string) => `res:${value}`);
    const throttled = throttle(fn, 300);

    const p1 = throttled("first");
    await expect(p1).resolves.toBe("res:first");
    expect(fn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100);
    const p2 = throttled("second");
    vi.advanceTimersByTime(50);
    const p3 = throttled("third");

    // Superseded trailing call settles cleanly to undefined.
    await expect(p2).resolves.toBeUndefined();
    expect(fn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(150);
    await expect(p3).resolves.toBe("res:third");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith("third");
  });

  it("executes immediately again once idle past the limit", async () => {
    const fn = vi.fn((n: number) => n * 2);
    const throttled = throttle(fn, 200);

    await expect(throttled(1)).resolves.toBe(2);
    vi.advanceTimersByTime(500);
    await expect(throttled(5)).resolves.toBe(10);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("propagates trailing rejections instead of hanging or dropping errors", async () => {
    const boom = new Error("network down");
    const fn = vi.fn(async (fail: boolean) => {
      if (fail) throw boom;
      return "ok";
    });
    const throttled = throttle(fn, 200);

    await expect(throttled(false)).resolves.toBe("ok");
    const pending = throttled(true);
    const assertion = expect(pending).rejects.toThrow("network down");
    await vi.advanceTimersByTimeAsync(200);
    await assertion;
  });
});
