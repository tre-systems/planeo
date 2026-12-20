import { z } from "zod";

// The action half of the LLM response: what the agent does this turn.
const MoveActionSchema = z.object({
  type: z.literal("move"),
  direction: z.enum(["forward", "backward"]),
  distance: z.number().positive(),
});

const TurnActionSchema = z.object({
  type: z.literal("turn"),
  direction: z.enum(["left", "right"]),
  degrees: z.number().min(1).max(180),
});

const LookAtActionSchema = z.object({
  type: z.literal("lookAt"),
  target: z.string().min(1).max(60),
});

const ApproachActionSchema = z.object({
  type: z.literal("approach"),
  target: z.string().min(1).max(60),
});

const NoActionSchema = z.object({
  type: z.literal("none"),
});

// A tagged union of the action variants; null means "no action".
export const AIActionSchema = z
  .discriminatedUnion("type", [
    MoveActionSchema,
    TurnActionSchema,
    LookAtActionSchema,
    ApproachActionSchema,
    NoActionSchema,
  ])
  .nullable();

export type AIAction = z.infer<typeof AIActionSchema>;

// The full JSON contract the vision model must return: an optional chat line,
// an optional compact memory note, an optional persistent multi-turn goal, and
// the action.
export const AIResponseSchema = z.object({
  chatMessage: z.string().optional(),
  memoryNote: z.string().max(160).optional(),
  currentGoal: z.string().max(100).optional(),
  action: AIActionSchema,
});

export type ParsedAIResponse = z.infer<typeof AIResponseSchema>;

// The agent's own situation, sent with each decision request so the model
// knows where it is and what it just did — without this every call is an
// amnesiac frame and agents spin in place. Length-capped like the chat
// history: the action is a billable public endpoint.
export const AgentSelfStateSchema = z.object({
  // World-space position, rounded; y is fixed so [x, z] carries the meaning.
  position: z.tuple([z.number(), z.number()]),
  // Compass-style yaw in degrees (atan2(dir.x, dir.z)), -180..180.
  headingDeg: z.number().min(-180).max(180),
  lastActions: z.array(AIActionSchema).max(5),
  // Compact rolling summary covering decisions evicted past the 5-action
  // window plus salient observations.
  memorySummary: z.string().max(400).optional(),
  // Persistent multi-turn intention carried across turns until achieved or updated.
  currentGoal: z.string().max(100).optional(),
  // Compact relative bearings/distances to nearby agents, visitors, cubes, and landmarks.
  nearbySummary: z.string().max(600).optional(),
});

export type AgentSelfState = z.infer<typeof AgentSelfStateSchema>;
