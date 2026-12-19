// EventHub Durable Object — the single authority for Planeo's shared real-time
// world. One instance (idFromName("global")) holds every connected client's eye,
// the physics boxes, and the set of open SSE connections, and broadcasts changes
// to all subscribers.
//
// Bundled by Wrangler (not Vite), so it imports domain schemas from their
// specific files via relative paths — never "@/domain" or modules that read
// process.env at load time.
import { DurableObject } from "cloudflare:workers";

import {
  ValidatedBoxUpdatePayloadSchema,
  type BoxEventType,
} from "../domain/box";
import { parseAgentsConfig, parseConfigInt } from "../domain/config";
import {
  EventSchema,
  ValidatedEyeUpdatePayloadSchema,
  type EyeUpdateType,
} from "../domain/event";
import {
  EYE_MAX_AGE_MS,
  EYE_PURGE_INTERVAL_MS,
} from "../domain/realtimeConstants";
import { EYE_Y_POSITION } from "../domain/sceneConstants";
import { log } from "../lib/log";

import {
  buildAgentSeedEyes,
  buildHostEvent,
  buildInitialBoxes,
  findStaleEyeIds,
  mergeBox,
  mergeEye,
  pickHost,
} from "./eventHubLogic";
import { tokensEqual } from "./tokenCompare";

import type { Vec3 } from "../domain/common";

const encoder = new TextEncoder();

// A consumer that stops reading its SSE stream would otherwise buffer every
// broadcast in DO memory; past this many unacknowledged writes it is dropped.
const MAX_PENDING_WRITES = 256;

type Subscriber = {
  writer: WritableStreamDefaultWriter<Uint8Array>;
  clientId: string;
  pendingWrites: number;
};

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;

export interface BudgetConsumeOptions {
  kind: "ai" | "tts";
  hourlyLimit: number;
  dailyLimit: number;
  neuronDailyLimit?: number | undefined;
  estimatedNeurons?: number | undefined;
  cooldownKey?: string | undefined;
  cooldownMs?: number | undefined;
}

export interface BudgetConsumeResult {
  allowed: boolean;
  entryId?: number | undefined;
  hourlyUsed: number;
  dailyUsed: number;
  dailyNeurons: number;
}

export interface BudgetStatusSnapshot {
  aiHourly: number;
  aiDaily: number;
  aiNeuronsDaily: number;
  ttsHourly: number;
  ttsDaily: number;
}

export class EventHub extends DurableObject<Env> {
  private readonly eyes = new Map<string, EyeUpdateType>();
  private readonly boxes = new Map<string, BoxEventType>();
  private readonly subs = new Set<Subscriber>();
  private readonly cooldowns = new Map<string, number>();

  private boxesInitialized = false;

  // The oldest connected client is the simulation host (drives the AI agents
  // and the box physics); re-elected when it disconnects.
  private host: string | undefined;

  private readonly numberOfBoxes: number;
  private readonly totalAgents: number;
  private readonly agentsConfig: string | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.numberOfBoxes = parseConfigInt(env.NUMBER_OF_BOXES, 5);
    this.totalAgents = parseConfigInt(env.TOTAL_AGENTS, 0);
    this.agentsConfig = env.AI_AGENTS_CONFIG || undefined;
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS usage_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          ts INTEGER NOT NULL,
          neurons REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_usage_log_kind_ts
          ON usage_log(kind, ts);
      `);
      // Safe online migration for live DOs created before the `neurons` column.
      const columns = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(usage_log)")
        .toArray();
      if (!columns.some((col) => col.name === "neurons")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE usage_log ADD COLUMN neurons REAL NOT NULL DEFAULT 0",
        );
      }
    });
  }

  // --- Durable SQLite budget accounting (exact across isolates & cold starts)

  // Backward-compatible signature: accepts either the V2 options object or the
  // legacy 3-argument (kind, hourlyLimit, dailyLimit) call during rolling DO
  // updates where Worker and DO versions briefly differ.
  consumeBudget(
    kindOrOptions: "ai" | "tts" | BudgetConsumeOptions,
    hourlyLimit?: number,
    dailyLimit?: number,
  ): BudgetConsumeResult {
    const options: BudgetConsumeOptions =
      typeof kindOrOptions === "string"
        ? {
            kind: kindOrOptions,
            hourlyLimit: hourlyLimit ?? 0,
            dailyLimit: dailyLimit ?? 0,
          }
        : kindOrOptions;
    return this.consumeBudgetV2(options);
  }

  consumeBudgetV2(options: BudgetConsumeOptions): BudgetConsumeResult {
    const now = Date.now();
    const hourCutoff = now - ONE_HOUR_MS;
    const dayCutoff = now - ONE_DAY_MS;
    const {
      kind,
      hourlyLimit,
      dailyLimit,
      neuronDailyLimit = 0,
      estimatedNeurons = 0,
      cooldownKey,
      cooldownMs = 0,
    } = options;

    this.ctx.storage.sql.exec("DELETE FROM usage_log WHERE ts < ?", dayCutoff);

    const hourlyUsed =
      this.ctx.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) AS count FROM usage_log WHERE kind = ? AND ts >= ?",
          kind,
          hourCutoff,
        )
        .one()?.count ?? 0;
    const dailyUsed =
      this.ctx.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) AS count FROM usage_log WHERE kind = ? AND ts >= ?",
          kind,
          dayCutoff,
        )
        .one()?.count ?? 0;
    const dailyNeurons =
      kind === "ai"
        ? (this.ctx.storage.sql
            .exec<{ total: number }>(
              "SELECT COALESCE(SUM(neurons), 0) AS total FROM usage_log WHERE kind = 'ai' AND ts >= ?",
              dayCutoff,
            )
            .one()?.total ?? 0)
        : 0;

    if (cooldownKey && cooldownMs > 0) {
      const lastTs = this.cooldowns.get(cooldownKey);
      if (lastTs !== undefined && now - lastTs < cooldownMs) {
        return {
          allowed: false,
          hourlyUsed,
          dailyUsed,
          dailyNeurons: Math.ceil(dailyNeurons),
        };
      }
    }

    const reserveNeurons =
      kind === "ai" && Number.isFinite(estimatedNeurons) && estimatedNeurons > 0
        ? estimatedNeurons
        : 0;

    if (
      hourlyUsed >= hourlyLimit ||
      dailyUsed >= dailyLimit ||
      (kind === "ai" &&
        neuronDailyLimit > 0 &&
        dailyNeurons + reserveNeurons > neuronDailyLimit)
    ) {
      return {
        allowed: false,
        hourlyUsed,
        dailyUsed,
        dailyNeurons: Math.ceil(dailyNeurons),
      };
    }

    this.ctx.storage.sql.exec(
      "INSERT INTO usage_log (kind, ts, neurons) VALUES (?, ?, ?)",
      kind,
      now,
      reserveNeurons,
    );
    const entryId =
      this.ctx.storage.sql
        .exec<{ id: number }>("SELECT last_insert_rowid() AS id")
        .one()?.id ?? undefined;

    if (cooldownKey && cooldownMs > 0) {
      this.cooldowns.set(cooldownKey, now);
      if (this.cooldowns.size > 128) {
        for (const [key, ts] of this.cooldowns) {
          if (now - ts > ONE_HOUR_MS) this.cooldowns.delete(key);
        }
      }
    }

    return {
      allowed: true,
      entryId,
      hourlyUsed: hourlyUsed + 1,
      dailyUsed: dailyUsed + 1,
      dailyNeurons: Math.ceil(dailyNeurons + reserveNeurons),
    };
  }

  reconcileBudgetNeurons(entryId: number, actualNeurons: number): void {
    if (!Number.isInteger(entryId) || entryId <= 0) return;
    const safeNeurons = Number.isFinite(actualNeurons)
      ? Math.max(1, Math.min(actualNeurons, 5000))
      : 10;
    this.ctx.storage.sql.exec(
      "UPDATE usage_log SET neurons = ? WHERE id = ?",
      safeNeurons,
      entryId,
    );
  }

  getBudgetStatus(): BudgetStatusSnapshot {
    const now = Date.now();
    const hourCutoff = now - ONE_HOUR_MS;
    const dayCutoff = now - ONE_DAY_MS;

    this.ctx.storage.sql.exec("DELETE FROM usage_log WHERE ts < ?", dayCutoff);

    const count = (kind: "ai" | "tts", since: number): number =>
      this.ctx.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) AS count FROM usage_log WHERE kind = ? AND ts >= ?",
          kind,
          since,
        )
        .one()?.count ?? 0;

    const aiNeuronsRaw =
      this.ctx.storage.sql
        .exec<{ total: number }>(
          "SELECT COALESCE(SUM(neurons), 0) AS total FROM usage_log WHERE kind = 'ai' AND ts >= ?",
          dayCutoff,
        )
        .one()?.total ?? 0;

    return {
      aiHourly: count("ai", hourCutoff),
      aiDaily: count("ai", dayCutoff),
      aiNeuronsDaily: Math.ceil(aiNeuronsRaw),
      ttsHourly: count("tts", hourCutoff),
      ttsDaily: count("tts", dayCutoff),
    };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET") return this.openStream(request);
    if (request.method === "POST") return this.handlePost(request);
    return new Response("Method not allowed", { status: 405 });
  }

  // Periodic housekeeping: drop eyes that have gone stale.
  async alarm(): Promise<void> {
    this.purgeStale();
    if (this.subs.size > 0 || this.eyes.size > 0) await this.scheduleAlarm();
  }

  private async scheduleAlarm(): Promise<void> {
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null) {
      await this.ctx.storage.setAlarm(Date.now() + EYE_PURGE_INTERVAL_MS);
    }
  }

  // --- SSE subscription -----------------------------------------------------

  private async openStream(request: Request): Promise<Response> {
    this.initializeBoxes();
    this.seedAgents();
    this.purgeStale();

    // `||` (not `??`): an empty `?id=` must also fall back, or "" becomes a
    // valid client id that can win host election while `if (this.host)`
    // suppresses the broadcast — freezing the simulation for everyone.
    const clientId =
      new URL(request.url).searchParams.get("id") || crypto.randomUUID();
    const { readable, writable } = new TransformStream<
      Uint8Array,
      Uint8Array
    >();
    const subscriber: Subscriber = {
      writer: writable.getWriter(),
      clientId,
      pendingWrites: 0,
    };
    this.subs.add(subscriber);
    this.electHost();
    log.debug("hub", "subscriber added", {
      subscribers: this.subs.size,
      host: this.host,
    });
    await this.scheduleAlarm();

    // Replay current world state + the current host to the new subscriber.
    for (const eye of this.eyes.values()) this.writeTo(subscriber, eye);
    for (const box of this.boxes.values()) this.writeTo(subscriber, box);
    if (this.host) {
      this.writeTo(
        subscriber,
        buildHostEvent(
          this.host,
          this.boxes,
          parseAgentsConfig(this.agentsConfig),
        ),
      );
    }

    request.signal.addEventListener("abort", () => this.drop(subscriber));

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  }

  private writeTo(subscriber: Subscriber, msg: unknown): void {
    if (subscriber.pendingWrites >= MAX_PENDING_WRITES) {
      log.warn("hub", "subscriber write queue full; dropping", {
        clientId: subscriber.clientId,
      });
      this.drop(subscriber);
      return;
    }
    subscriber.pendingWrites++;
    subscriber.writer
      .write(encoder.encode(`data:${JSON.stringify(msg)}\n\n`))
      .then(
        () => subscriber.pendingWrites--,
        () => this.drop(subscriber),
      );
  }

  private drop(subscriber: Subscriber): void {
    if (!this.subs.delete(subscriber)) return;
    subscriber.writer.close().catch(() => {});
    log.debug("hub", "subscriber dropped", { subscribers: this.subs.size });
    this.electHost();
  }

  private broadcast(msg: unknown): void {
    for (const subscriber of this.subs) this.writeTo(subscriber, msg);
  }

  // Elect the oldest connected client as host; broadcast only on change.
  private electHost(): void {
    const newHost = pickHost([...this.subs].map((s) => s.clientId));
    if (newHost !== this.host) {
      this.host = newHost;
      if (this.host) {
        this.broadcast(
          buildHostEvent(
            this.host,
            this.boxes,
            parseAgentsConfig(this.agentsConfig),
          ),
        );
      }
    }
  }

  // --- POST: ingest client/AI events ---------------------------------------

  private async handlePost(request: Request): Promise<Response> {
    // Optional write gate: with WORLD_WRITE_TOKEN set, only bearers may post
    // events — everyone else stays a read-only spectator on the SSE stream.
    const requiredToken = (this.env.WORLD_WRITE_TOKEN as string) || "";
    if (requiredToken) {
      const auth = request.headers.get("authorization") ?? "";
      const provided = auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
      if (!tokensEqual(provided, requiredToken)) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const parsed = EventSchema.safeParse(payload);
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid event structure", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const event = parsed.data;

    if (event.type === "eyeUpdate") {
      const validated = ValidatedEyeUpdatePayloadSchema.safeParse(event);
      if (!validated.success) {
        return Response.json(
          { error: "Invalid eyeUpdate", details: validated.error.flatten() },
          { status: 400 },
        );
      }
      this.setEye(
        validated.data.id,
        validated.data.p,
        validated.data.l,
        validated.data.name,
      );
    } else if (event.type === "chatMessage") {
      this.broadcast(event);
    } else if (event.type === "boxUpdate") {
      const validated = ValidatedBoxUpdatePayloadSchema.safeParse(event);
      if (!validated.success) {
        return Response.json(
          { error: "Invalid boxUpdate", details: validated.error.flatten() },
          { status: 400 },
        );
      }
      this.setBox(
        validated.data.id,
        validated.data.p,
        validated.data.o,
        validated.data.lv,
        validated.data.av,
      );
    } else {
      // "box" and "host" are server → client only; accepting them silently
      // would hide client protocol drift.
      return Response.json(
        { error: "Unsupported event type" },
        { status: 400 },
      );
    }

    return Response.json({ ok: true });
  }

  // --- State mutations (broadcast on change) -------------------------------

  private setEye(
    id: string,
    p: Vec3 | undefined,
    l: Vec3 | undefined,
    name: string | undefined,
  ): void {
    const msg = mergeEye(this.eyes.get(id), { id, p, l, name }, Date.now());
    if (!msg) return;
    this.eyes.set(id, msg);
    this.broadcast(msg);
  }

  private setBox(
    id: string,
    p: Vec3 | undefined,
    o: Vec3 | undefined,
    lv: Vec3 | undefined,
    av: Vec3 | undefined,
  ): void {
    const msg = mergeBox(this.boxes.get(id), { id, p, o, lv, av }, Date.now());
    if (!msg) return;
    this.boxes.set(id, msg);
    this.broadcast(msg);
  }

  private purgeStale(): void {
    for (const id of findStaleEyeIds(this.eyes, Date.now(), EYE_MAX_AGE_MS)) {
      this.eyes.delete(id);
    }
  }

  // --- One-time world setup ------------------------------------------------

  private initializeBoxes(): void {
    if (this.boxesInitialized || this.numberOfBoxes === 0) {
      this.boxesInitialized = true;
      return;
    }
    for (const box of buildInitialBoxes(this.numberOfBoxes, Date.now())) {
      this.boxes.set(box.id, box);
    }
    this.boxesInitialized = true;
  }

  // Runs on every stream open (not one-shot): the stale-eye purge removes
  // agent eyes when no host has been posting updates, and a world whose seeds
  // could never return would stay agentless until the DO is evicted.
  private seedAgents(): void {
    if (this.totalAgents <= 0) return;

    const seeds = buildAgentSeedEyes(
      parseAgentsConfig(this.agentsConfig),
      this.totalAgents,
      EYE_Y_POSITION,
      Date.now(),
    );
    for (const eye of seeds) {
      if (this.eyes.has(eye.id)) continue;
      this.eyes.set(eye.id, eye);
      this.broadcast(eye);
    }
  }
}
