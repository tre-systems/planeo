import { z } from "zod";

export const WIRE_FORMAT_VERSION = 1 as const;

export const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof Vec3Schema>;
