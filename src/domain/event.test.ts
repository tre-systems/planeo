import { describe, expect, it } from "vitest";

import { WIRE_FORMAT_VERSION } from "./common";
import { EventSchema, ValidatedEyeUpdatePayloadSchema } from "./event";

const t = 1;

describe("EventSchema", () => {
  it("accepts the valid event variants", () => {
    expect(
      EventSchema.safeParse({ type: "eyeUpdate", id: "u1", p: [1, 2, 3], t })
        .success,
    ).toBe(true);
    expect(EventSchema.safeParse({ type: "eyeLeave", id: "u1" }).success).toBe(
      true,
    );
    expect(
      EventSchema.safeParse({
        v: WIRE_FORMAT_VERSION,
        type: "chatMessage",
        id: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        userId: "u",
        text: "hi",
        timestamp: t,
      }).success,
    ).toBe(true);
    expect(
      EventSchema.safeParse({
        type: "box",
        id: "b1",
        p: [0, 0, 0],
        o: [0, 0, 0],
        lv: [1, 0, 0],
        av: [0, 0.5, 0],
        c: "#fff",
        t,
      }).success,
    ).toBe(true);
    expect(
      EventSchema.safeParse({
        type: "boxUpdate",
        id: "b1",
        p: [0, 0, 0],
        lv: [0.5, 0, -1],
        av: [0, 0, 0],
      }).success,
    ).toBe(true);
    expect(
      EventSchema.safeParse({
        type: "host",
        hostId: "client-1",
        boxes: {
          b1: { p: [1, 2, 3], o: [0, 0, 0], lv: [2, 0, 0], av: [0, 1, 0] },
        },
        agents: [{ id: "a1", displayName: "Ada" }],
      }).success,
    ).toBe(true);
  });

  it("defaults missing wire version to current version and rejects mismatched versions", () => {
    const parsed = EventSchema.parse({ type: "host", hostId: "client-1" });
    expect(parsed).toEqual({
      v: WIRE_FORMAT_VERSION,
      type: "host",
      hostId: "client-1",
    });
    expect(
      EventSchema.safeParse({
        v: WIRE_FORMAT_VERSION + 1,
        type: "host",
        hostId: "client-1",
      }).success,
    ).toBe(false);
    expect(
      EventSchema.safeParse({
        v: "1",
        type: "host",
        hostId: "client-1",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown types and bad shapes", () => {
    expect(
      EventSchema.safeParse({ type: "aiVision", userId: "u" }).success,
    ).toBe(false);
    expect(EventSchema.safeParse({ type: "nope" }).success).toBe(false);
    // missing id
    expect(
      EventSchema.safeParse({ type: "eyeUpdate", p: [1, 2, 3], t }).success,
    ).toBe(false);
    // p is not a 3-tuple
    expect(
      EventSchema.safeParse({ type: "eyeUpdate", id: "u", p: [1, 2], t })
        .success,
    ).toBe(false);
    // host without a hostId
    expect(EventSchema.safeParse({ type: "host" }).success).toBe(false);
  });

  it("strips unknown fields while normalizing the wire version", () => {
    expect(
      EventSchema.parse({ type: "host", hostId: "client-1", extra: true }),
    ).toEqual({ v: WIRE_FORMAT_VERSION, type: "host", hostId: "client-1" });
  });

  it("retains the flattened validation-error envelope", () => {
    const result = EventSchema.safeParse({ type: "eyeUpdate", id: "", t });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("Expected invalid event");
    const details = result.error.flatten();
    expect(details.formErrors).toEqual([]);
    expect(details.fieldErrors).toMatchObject({ id: [expect.any(String)] });
  });
});

describe("ValidatedEyeUpdatePayloadSchema", () => {
  it("requires at least a position or a lookAt", () => {
    expect(
      ValidatedEyeUpdatePayloadSchema.safeParse({
        type: "eyeUpdate",
        id: "u",
        t,
      }).success,
    ).toBe(false);
    expect(
      ValidatedEyeUpdatePayloadSchema.safeParse({
        type: "eyeUpdate",
        id: "u",
        l: [0, 0, 0],
        t,
      }).success,
    ).toBe(true);
  });
});
