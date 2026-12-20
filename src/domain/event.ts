import { z } from "zod";

import { AgentMemoryStateSchema } from "./agentMemory";
import { BoxEventSchema, BoxUpdatePayloadSchema } from "./box";
import { Vec3Schema, WIRE_FORMAT_VERSION } from "./common";
import { AIAgentSchema } from "./config";
import { MessageSchema } from "./message";

const EyeUpdateSchema = z.object({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("eyeUpdate"),
  id: z.string().min(1),
  name: z.string().optional(),
  p: Vec3Schema.optional(),
  l: Vec3Schema.optional(),
  t: z.number(),
});
export type EyeUpdateType = z.infer<typeof EyeUpdateSchema>;

// Server → client: emitted immediately when a transient human subscriber
// disconnects so other clients fade their eyeball out cleanly instead of
// waiting for the 30 s stale-eye purge.
export const EyeLeaveEventSchema = z.object({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("eyeLeave"),
  id: z.string().min(1),
});
export type EyeLeaveEventType = z.infer<typeof EyeLeaveEventSchema>;

export const ChatMessageEventSchema = MessageSchema.extend({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("chatMessage"),
});
export type ChatMessageEventType = z.infer<typeof ChatMessageEventSchema>;

// Snapshot of a box's pose and velocity attached to a `host` event so the
// newly elected host resumes dynamic physics without freezing or resetting.
export const BoxHandoffSnapshotSchema = z.object({
  p: Vec3Schema.optional(),
  o: Vec3Schema.optional(),
  lv: Vec3Schema,
  av: Vec3Schema,
});
export type BoxHandoffSnapshot = z.infer<typeof BoxHandoffSnapshotSchema>;

// Server → client: designates the current simulation host (the one client that
// drives the AI agents and box physics), optionally carrying box velocity
// snapshots for seamless handoff and the authoritative agent roster.
export const HostEventSchema = z.object({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("host"),
  hostId: z.string(),
  boxes: z.record(z.string(), BoxHandoffSnapshotSchema).optional(),
  agents: z.array(AIAgentSchema).optional(),
});
export type HostEventType = z.infer<typeof HostEventSchema>;

// Client → server: advertises whether this active tab is currently eligible
// to drive the AI loop (visible, unpaused, not idle-paused) so EventHub can
// hand Host over to a foreground visitor instead of freezing agents.
export const HostStatusEventSchema = z.object({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("hostStatus"),
  aiReady: z.boolean(),
});
export type HostStatusEventType = z.infer<typeof HostStatusEventSchema>;

// Host → server → all clients: persists and synchronizes each AI agent's
// rolling long-term memory across Host handoffs and empty-room restarts.
export const AgentMemoryEventSchema = z.object({
  v: z.literal(WIRE_FORMAT_VERSION).default(WIRE_FORMAT_VERSION),
  type: z.literal("agentMemory"),
  agentId: z.string().min(1),
  memory: AgentMemoryStateSchema,
});
export type AgentMemoryEventType = z.infer<typeof AgentMemoryEventSchema>;

export const EventSchema = z.discriminatedUnion("type", [
  EyeUpdateSchema,
  EyeLeaveEventSchema,
  ChatMessageEventSchema,
  BoxEventSchema,
  BoxUpdatePayloadSchema,
  HostEventSchema,
  HostStatusEventSchema,
  AgentMemoryEventSchema,
]);

export const ValidatedEyeUpdatePayloadSchema = EyeUpdateSchema.refine(
  (data) => data.p !== undefined || data.l !== undefined,
  {
    message:
      "Eye update must contain either 'p' (position) or 'l' (lookAt) or both.",
  },
);
