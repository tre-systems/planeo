import { z } from "zod";

import { Vec3Schema, WIRE_FORMAT_VERSION } from "./common";

// The box state broadcast to clients over SSE.
export const BoxEventSchema = z.object({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("box"),
  id: z.string().min(1),
  p: Vec3Schema, // Position
  o: Vec3Schema, // Orientation, as Euler angles
  c: z.string(), // Color, hex string (e.g. "#FF0000")
  lv: Vec3Schema.optional(), // Linear velocity (for seamless host handoff)
  av: Vec3Schema.optional(), // Angular velocity (for seamless host handoff)
  t: z.number(), // Timestamp of last update (server-stamped)
});
export type BoxEventType = z.infer<typeof BoxEventSchema>;

// The payload a client sends to update a box; the server stamps 't' on
// receive/broadcast, so it is absent here.
export const BoxUpdatePayloadSchema = z.object({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("boxUpdate"),
  id: z.string().min(1),
  p: Vec3Schema.optional(),
  o: Vec3Schema.optional(),
  lv: Vec3Schema.optional(),
  av: Vec3Schema.optional(),
});
export type BoxUpdatePayloadType = z.infer<typeof BoxUpdatePayloadSchema>;

// Refine to ensure at least position or orientation is present
export const ValidatedBoxUpdatePayloadSchema = BoxUpdatePayloadSchema.refine(
  (data) => data.p !== undefined || data.o !== undefined,
  {
    message:
      "Box update must contain either 'p' (position) or 'o' (orientation) or both.",
  },
);
export type ValidatedBoxUpdatePayloadType = z.infer<
  typeof ValidatedBoxUpdatePayloadSchema
>;
