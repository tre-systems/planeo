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
  BoxEventSchema,
  ValidatedBoxUpdatePayloadSchema,
  type BoxEventType,
} from "../domain/box";
import { WIRE_FORMAT_VERSION, type Vec3 } from "../domain/common";
import { parseAgentsConfig, parseConfigInt } from "../domain/config";
import {
  ChatMessageEventSchema,
  EventSchema,
  ValidatedEyeUpdatePayloadSchema,
  type ChatMessageEventType,
  type EyeLeaveEventType,
  type EyeUpdateType,
} from "../domain/event";
import {
  EYE_MAX_AGE_MS,
  EYE_PURGE_INTERVAL_MS,
  SUBSCRIBER_HEARTBEAT_TIMEOUT_MS,
} from "../domain/realtimeConstants";
import { EYE_Y_POSITION } from "../domain/sceneConstants";
import { log } from "../lib/log";

import { readBudgetLimits } from "./aiGuard";
import {
  MAX_PERSISTED_CHAT_MESSAGES,
  buildAgentSeedEyes,
  buildHostEvent,
  buildInitialBoxes,
  findStaleEyeIds,
  mergeBox,
  mergeEye,
  pickHost,
} from "./eventHubLogic";
import { tokensEqual } from "./tokenCompare";
import {
  estimateAuraNeurons,
  getAuraSpeakerForAgent,
  isWorkersTtsAvailable,
  prepareSpeechText,
  synthesizeAuraSpeech,
} from "./tts";

const encoder = new TextEncoder();

// A consumer that stops reading its SSE stream would otherwise buffer every
// broadcast in DO memory; past this many unacknowledged writes it is dropped.
const MAX_PENDING_WRITES = 256;

// After a verified clean-leave beacon, ignore any in-flight trailing eyeUpdate
// for that clientId for a few seconds so a request sent milliseconds before
// tab close cannot resurrect a departed eyeball. Cleared immediately on any
// new SSE stream for that clientId so reconnects re-announce instantly.
const RECENT_LEAVE_GRACE_MS = 3_000;

type Subscriber = {
  writer: WritableStreamDefaultWriter<Uint8Array>;
  clientId: string;
  streamToken: string | undefined;
  active: boolean;
  lastHeartbeatAt: number;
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

export type AgentAudioResult =
  | {
      ok: true;
      audio: Uint8Array;
      mimeType: string;
      speaker: string;
      cached: boolean;
    }
  | {
      ok: false;
      reason: "not-found" | "rate-limited" | "invalid-input" | "unavailable";
    };

type CachedAudioEntry = {
  audio: Uint8Array;
  mimeType: string;
  speaker: string;
};

export class EventHub extends DurableObject<Env> {
  private readonly eyes = new Map<string, EyeUpdateType>();
  private readonly boxes = new Map<string, BoxEventType>();
  private readonly recentChat: ChatMessageEventType[] = [];
  private readonly subs = new Set<Subscriber>();
  private readonly cooldowns = new Map<string, number>();
  private readonly recentlyLeft = new Map<string, number>();
  private readonly audioCache = new Map<string, CachedAudioEntry>();
  private readonly inFlightAudio = new Map<string, Promise<AgentAudioResult>>();

  private boxesInitialized = false;

  // The oldest active connected client is the simulation host (drives the AI
  // agents and the box physics); re-elected when a client activates or drops.
  private host: string | undefined;

  private readonly numberOfBoxes: number;
  private readonly totalAgents: number;
  private readonly agentsConfig: string | undefined;
  private readonly agentIds: Set<string>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.numberOfBoxes = parseConfigInt(env.NUMBER_OF_BOXES, 5);
    this.totalAgents = parseConfigInt(env.TOTAL_AGENTS, 0);
    this.agentsConfig = env.AI_AGENTS_CONFIG || undefined;
    this.agentIds = new Set(
      parseAgentsConfig(this.agentsConfig)
        .slice(0, this.totalAgents)
        .map((a) => a.id),
    );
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
        CREATE TABLE IF NOT EXISTS world_boxes (
          id TEXT PRIMARY KEY,
          state_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS world_agents (
          id TEXT PRIMARY KEY,
          state_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chat_history (
          id TEXT PRIMARY KEY,
          msg_json TEXT NOT NULL,
          ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_history_ts
          ON chat_history(ts);
        CREATE TABLE IF NOT EXISTS chat_audio (
          message_id TEXT PRIMARY KEY,
          speaker TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          audio BLOB NOT NULL,
          ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_audio_ts
          ON chat_audio(ts);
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
      this.hydratePersistedWorld();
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
    // Sum Workers AI Neurons across BOTH vision/chat ("ai") and Deepgram
    // Aura-1 speech ("tts") so combined usage stays strictly inside the single
    // 10,000 free Neurons/day Cloudflare allowance.
    const dailyNeurons =
      this.ctx.storage.sql
        .exec<{ total: number }>(
          "SELECT COALESCE(SUM(neurons), 0) AS total FROM usage_log WHERE ts >= ?",
          dayCutoff,
        )
        .one()?.total ?? 0;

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
      Number.isFinite(estimatedNeurons) && estimatedNeurons > 0
        ? estimatedNeurons
        : 0;

    if (
      hourlyUsed >= hourlyLimit ||
      dailyUsed >= dailyLimit ||
      (neuronDailyLimit > 0 &&
        reserveNeurons > 0 &&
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
          "SELECT COALESCE(SUM(neurons), 0) AS total FROM usage_log WHERE ts >= ?",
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

  // --- Shared once-for-all-clients agent speech cache -----------------------

  // Synthesize an AI agent's chat message AT MOST ONCE globally across all
  // connected viewers and Cloudflare PoPs. Concurrent requests for the same
  // messageId share one in-flight promise, and the resulting MP3 is persisted
  // in the 20-entry `chat_audio` SQLite LRU table. Only real AI agent messages
  // present in `recentChat` are eligible (no arbitrary TTS proxy abuse).
  async getOrSynthesizeAgentAudio(
    messageId: string,
  ): Promise<AgentAudioResult> {
    if (!messageId || messageId.length > 64) {
      return { ok: false, reason: "invalid-input" };
    }

    const msg = this.recentChat.find((entry) => entry.id === messageId);
    if (!msg || !this.agentIds.has(msg.userId)) {
      return { ok: false, reason: "not-found" };
    }

    const memHit = this.audioCache.get(messageId);
    if (memHit) {
      return { ok: true, ...memHit, cached: true };
    }

    const dbHit = this.readPersistedAudio(messageId);
    if (dbHit) {
      this.rememberAudio(messageId, dbHit);
      return { ok: true, ...dbHit, cached: true };
    }

    const existingFlight = this.inFlightAudio.get(messageId);
    if (existingFlight) {
      return existingFlight;
    }

    const flight = this.synthesizeAndStoreAudio(msg).finally(() => {
      this.inFlightAudio.delete(messageId);
    });
    this.inFlightAudio.set(messageId, flight);
    return flight;
  }

  private async synthesizeAndStoreAudio(
    msg: ChatMessageEventType,
  ): Promise<AgentAudioResult> {
    const envRecord = this.env as Partial<Env> & Record<string, unknown>;
    if (!isWorkersTtsAvailable(envRecord)) {
      return { ok: false, reason: "unavailable" };
    }

    const text = prepareSpeechText(msg.text);
    if (!text) {
      return { ok: false, reason: "invalid-input" };
    }

    const speaker = getAuraSpeakerForAgent(msg.userId);
    const limits = readBudgetLimits(this.env);
    const budget = this.consumeBudgetV2({
      kind: "tts",
      hourlyLimit: limits.ttsHourlyLimit,
      dailyLimit: limits.ttsDailyLimit,
      neuronDailyLimit: limits.aiNeuronsDailyLimit,
      estimatedNeurons: estimateAuraNeurons(text),
    });
    if (!budget.allowed) {
      log.warn("tts", "Durable TTS / Neuron budget reached; skipping", {
        messageId: msg.id,
        dailyNeurons: budget.dailyNeurons,
      });
      return { ok: false, reason: "rate-limited" };
    }

    const synthesized = await synthesizeAuraSpeech(envRecord, text, speaker);
    if (!synthesized.ok) {
      return { ok: false, reason: synthesized.reason };
    }

    const entry: CachedAudioEntry = {
      audio: synthesized.audio,
      mimeType: synthesized.mimeType,
      speaker: synthesized.speaker,
    };
    this.rememberAudio(msg.id, entry);
    this.persistAudio(msg.id, entry, msg.timestamp);
    return { ok: true, ...entry, cached: false };
  }

  private rememberAudio(messageId: string, entry: CachedAudioEntry): void {
    this.audioCache.set(messageId, entry);
    while (this.audioCache.size > MAX_PERSISTED_CHAT_MESSAGES) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.audioCache.delete(oldestKey);
    }
  }

  private readPersistedAudio(messageId: string): CachedAudioEntry | null {
    try {
      const rows = this.ctx.storage.sql
        .exec<{
          speaker: string;
          mime_type: string;
          audio: ArrayBuffer;
        }>(
          "SELECT speaker, mime_type, audio FROM chat_audio WHERE message_id = ?",
          messageId,
        )
        .toArray();
      const row = rows[0];
      if (!row || !row.audio) return null;
      const audio = new Uint8Array(row.audio);
      if (audio.byteLength === 0) return null;
      return { audio, mimeType: row.mime_type, speaker: row.speaker };
    } catch (error) {
      log.warn("tts", "Failed to read persisted chat audio", {
        error: String(error),
      });
      return null;
    }
  }

  private persistAudio(
    messageId: string,
    entry: CachedAudioEntry,
    ts: number,
  ): void {
    try {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO chat_audio (message_id, speaker, mime_type, audio, ts) VALUES (?, ?, ?, ?, ?)",
        messageId,
        entry.speaker,
        entry.mimeType,
        entry.audio,
        ts,
      );
      this.ctx.storage.sql.exec(
        `DELETE FROM chat_audio WHERE message_id NOT IN (
          SELECT message_id FROM chat_audio ORDER BY ts DESC LIMIT ?
        )`,
        MAX_PERSISTED_CHAT_MESSAGES,
      );
    } catch (error) {
      log.warn("tts", "Failed to persist chat audio", {
        error: String(error),
      });
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET") return this.openStream(request);
    if (request.method === "POST") return this.handlePost(request);
    return new Response("Method not allowed", { status: 405 });
  }

  // Periodic housekeeping: drop transient human eyes and unresponsive active
  // hosts that have gone stale, and send an SSE comment keepalive so broken
  // downstream sockets surface and drop cleanly. Only reschedule while
  // subscribers or transient (non-agent) eyes remain so an empty world lets
  // the Durable Object hibernate at $0.
  async alarm(): Promise<void> {
    this.purgeStale();
    if (this.subs.size > 0) {
      // Named `ping` event (not just a `:` comment) so browser EventSource
      // clients can observe SSE liveness via `addEventListener("ping", ...)`
      // without triggering `onmessage` JSON parsing, while still flushing a
      // keepalive frame every 10 s well inside Cloudflare's 100 s idle limit.
      const ping = encoder.encode("event: ping\ndata: 1\n\n");
      for (const subscriber of [...this.subs]) {
        this.writeRaw(subscriber, ping);
      }
    }
    const hasTransientEyes = [...this.eyes.keys()].some(
      (id) => !this.agentIds.has(id),
    );
    if (this.subs.size > 0 || hasTransientEyes) await this.scheduleAlarm();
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

    const url = new URL(request.url);
    // `||` (not `??`): an empty `?id=` must also fall back, or "" becomes a
    // valid client id that can win host election while `if (this.host)`
    // suppresses the broadcast — freezing the simulation for everyone.
    const clientId = url.searchParams.get("id") || crypto.randomUUID();
    const streamToken = url.searchParams.get("sid") || undefined;
    const active = url.searchParams.get("active") === "1";
    this.recentlyLeft.delete(clientId);

    const { readable, writable } = new TransformStream<
      Uint8Array,
      Uint8Array
    >();
    const writer = writable.getWriter();
    const now = Date.now();
    const subscriber: Subscriber = {
      writer,
      clientId,
      streamToken,
      active,
      lastHeartbeatAt: now,
      pendingWrites: 0,
    };

    writer.closed.then(
      () => this.drop(subscriber),
      () => this.drop(subscriber),
    );

    // Replay current world state (eyes, boxes, recent chat) BEFORE host
    // election so the joining client populates boxStore before any `host`
    // handoff snapshot arrives. Refresh timestamps on persistent AI agents so
    // joining clients never sweep them as stale.
    for (const eye of this.eyes.values()) {
      this.writeTo(
        subscriber,
        this.agentIds.has(eye.id) ? { ...eye, t: now } : eye,
      );
    }
    for (const box of this.boxes.values()) this.writeTo(subscriber, box);
    for (const chat of this.recentChat) this.writeTo(subscriber, chat);

    this.subs.add(subscriber);
    const hostChanged = this.electHost();
    if (this.host && !hostChanged) {
      this.writeTo(
        subscriber,
        buildHostEvent(
          this.host,
          this.boxes,
          parseAgentsConfig(this.agentsConfig),
        ),
      );
    }
    log.debug("hub", "subscriber added", {
      subscribers: this.subs.size,
      host: this.host,
      active,
    });
    await this.scheduleAlarm();

    request.signal.addEventListener("abort", () => this.drop(subscriber));

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  }

  private writeRaw(subscriber: Subscriber, chunk: Uint8Array): void {
    if (subscriber.pendingWrites >= MAX_PENDING_WRITES) {
      log.warn("hub", "subscriber write queue full; dropping", {
        clientId: subscriber.clientId,
      });
      this.drop(subscriber);
      return;
    }
    subscriber.pendingWrites++;
    subscriber.writer.write(chunk).then(
      () => subscriber.pendingWrites--,
      () => this.drop(subscriber),
    );
  }

  private writeTo(subscriber: Subscriber, msg: unknown): void {
    this.writeRaw(
      subscriber,
      encoder.encode(`data:${JSON.stringify(msg)}\n\n`),
    );
  }

  private drop(subscriber: Subscriber): void {
    if (!this.subs.delete(subscriber)) return;
    subscriber.writer.close().catch(() => {});

    // Only remove the departing client's eyeball when no other live stream
    // shares the same clientId (avoids deleting on a rapid reconnect race) and
    // never remove persistent AI agents.
    const stillConnected = [...this.subs].some(
      (s) => s.clientId === subscriber.clientId,
    );
    if (
      !stillConnected &&
      !this.agentIds.has(subscriber.clientId) &&
      this.eyes.delete(subscriber.clientId)
    ) {
      const leave: EyeLeaveEventType = {
        v: WIRE_FORMAT_VERSION,
        type: "eyeLeave",
        id: subscriber.clientId,
      };
      this.broadcast(leave);
    }

    log.debug("hub", "subscriber dropped", { subscribers: this.subs.size });
    this.electHost();
  }

  private broadcast(msg: unknown): void {
    const chunk = encoder.encode(`data:${JSON.stringify(msg)}\n\n`);
    for (const subscriber of [...this.subs]) this.writeRaw(subscriber, chunk);
  }

  // Elect the oldest *active* connected client as host (falling back to the
  // oldest connected client when nobody has entered yet); broadcast on change.
  private electHost(): boolean {
    const newHost = pickHost(this.subs);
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
      return true;
    }
    return false;
  }

  private markClientActive(clientId: string): boolean {
    const now = Date.now();
    let matched = false;
    let promoted = false;
    for (const sub of this.subs) {
      if (sub.clientId === clientId) {
        matched = true;
        sub.lastHeartbeatAt = now;
        if (!sub.active) {
          sub.active = true;
          promoted = true;
        }
      }
    }
    if (promoted) this.electHost();
    return matched;
  }

  // --- POST: ingest client/AI events ---------------------------------------

  private async handlePost(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // Authenticated clean-leave beacon from a closing/disconnecting browser
    // tab. Requires matching the exact per-stream `sid` secret sent when the
    // SSE stream opened so nobody can disconnect another visitor.
    if (url.searchParams.get("leave") === "1") {
      const leaveId = url.searchParams.get("id") ?? "";
      const leaveSid = url.searchParams.get("sid") ?? "";
      let matched = false;
      if (leaveId && leaveSid) {
        for (const sub of [...this.subs]) {
          if (
            sub.clientId === leaveId &&
            sub.streamToken &&
            tokensEqual(sub.streamToken, leaveSid)
          ) {
            matched = true;
            this.drop(sub);
          }
        }
        if (matched && ![...this.subs].some((s) => s.clientId === leaveId)) {
          const now = Date.now();
          this.recentlyLeft.set(leaveId, now);
          if (this.recentlyLeft.size > 64) {
            for (const [id, ts] of this.recentlyLeft) {
              if (now - ts >= RECENT_LEAVE_GRACE_MS) {
                this.recentlyLeft.delete(id);
              }
            }
          }
        }
      }
      log.debug("hub", "leave beacon processed", {
        leaveId,
        matched,
        subscribers: this.subs.size,
      });
      return Response.json({ ok: true });
    }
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
      // A human posting their first eyeUpdate has dismissed StartOverlay and
      // mounted the 3D scene — mark them active so they win host over any idle
      // pre-start tabs. Ignore stale in-flight eyeUpdates that arrive right
      // after a verified clean-leave beacon so departed eyeballs don't bounce
      // back as ghosts.
      let subscribed: boolean | undefined;
      if (!this.agentIds.has(validated.data.id)) {
        const leftAt = this.recentlyLeft.get(validated.data.id);
        if (leftAt !== undefined) {
          if (Date.now() - leftAt < RECENT_LEAVE_GRACE_MS) {
            return Response.json({ ok: true, subscribed: false });
          }
          this.recentlyLeft.delete(validated.data.id);
        }
        subscribed = this.markClientActive(validated.data.id);
      }
      this.setEye(
        validated.data.id,
        validated.data.p,
        validated.data.l,
        validated.data.name,
      );
      if (subscribed !== undefined) {
        return Response.json({ ok: true, subscribed });
      }
    } else if (event.type === "chatMessage") {
      this.recordChatMessage(event);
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
      // "box", "host", and "eyeLeave" are server → client only; accepting them
      // silently would hide client protocol drift.
      return Response.json(
        { error: "Unsupported event type" },
        { status: 400 },
      );
    }

    return Response.json({ ok: true });
  }

  // --- State mutations + SQLite persistence --------------------------------

  private setEye(
    id: string,
    p: Vec3 | undefined,
    l: Vec3 | undefined,
    name: string | undefined,
  ): void {
    const msg = mergeEye(this.eyes.get(id), { id, p, l, name }, Date.now());
    if (!msg) return;
    this.eyes.set(id, msg);
    if (this.agentIds.has(id)) {
      this.persistAgent(msg);
    }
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
    this.persistBox(msg);
    this.broadcast(msg);
  }

  private recordChatMessage(msg: ChatMessageEventType): void {
    if (this.recentChat.some((existing) => existing.id === msg.id)) return;
    this.recentChat.push(msg);
    while (this.recentChat.length > MAX_PERSISTED_CHAT_MESSAGES) {
      this.recentChat.shift();
    }
    try {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO chat_history (id, msg_json, ts) VALUES (?, ?, ?)",
        msg.id,
        JSON.stringify(msg),
        msg.timestamp,
      );
      this.ctx.storage.sql.exec(
        `DELETE FROM chat_history WHERE id NOT IN (
          SELECT id FROM chat_history ORDER BY ts DESC LIMIT ?
        )`,
        MAX_PERSISTED_CHAT_MESSAGES,
      );
    } catch (error) {
      log.warn("hub", "Failed to persist chat message", {
        error: String(error),
      });
    }
  }

  private persistBox(box: BoxEventType): void {
    try {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO world_boxes (id, state_json, updated_at) VALUES (?, ?, ?)",
        box.id,
        JSON.stringify(box),
        box.t,
      );
    } catch (error) {
      log.warn("hub", "Failed to persist box", { error: String(error) });
    }
  }

  private persistAgent(eye: EyeUpdateType): void {
    try {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO world_agents (id, state_json, updated_at) VALUES (?, ?, ?)",
        eye.id,
        JSON.stringify(eye),
        eye.t,
      );
    } catch (error) {
      log.warn("hub", "Failed to persist agent eye", { error: String(error) });
    }
  }

  private hydratePersistedWorld(): void {
    const now = Date.now();
    try {
      const boxRows = this.ctx.storage.sql
        .exec<{ state_json: string }>("SELECT state_json FROM world_boxes")
        .toArray();
      for (const row of boxRows) {
        try {
          const parsed = BoxEventSchema.safeParse(JSON.parse(row.state_json));
          if (parsed.success) {
            // Reset stale velocities on cold start while keeping resting poses.
            this.boxes.set(parsed.data.id, {
              ...parsed.data,
              lv: [0, 0, 0],
              av: [0, 0, 0],
            });
          }
        } catch {
          // Ignore malformed persisted row.
        }
      }
      if (this.boxes.size >= this.numberOfBoxes && this.numberOfBoxes > 0) {
        this.boxesInitialized = true;
      }

      const agentRows = this.ctx.storage.sql
        .exec<{ state_json: string }>("SELECT state_json FROM world_agents")
        .toArray();
      for (const row of agentRows) {
        try {
          const parsed = ValidatedEyeUpdatePayloadSchema.safeParse(
            JSON.parse(row.state_json),
          );
          if (parsed.success && this.agentIds.has(parsed.data.id)) {
            this.eyes.set(parsed.data.id, { ...parsed.data, t: now });
          }
        } catch {
          // Ignore malformed persisted row.
        }
      }

      const chatRows = this.ctx.storage.sql
        .exec<{ msg_json: string }>(
          "SELECT msg_json FROM chat_history ORDER BY ts DESC LIMIT ?",
          MAX_PERSISTED_CHAT_MESSAGES,
        )
        .toArray()
        .reverse();
      for (const row of chatRows) {
        try {
          const parsed = ChatMessageEventSchema.safeParse(
            JSON.parse(row.msg_json),
          );
          if (parsed.success) {
            this.recentChat.push(parsed.data);
          }
        } catch {
          // Ignore malformed persisted row.
        }
      }
    } catch (error) {
      log.warn("hub", "Failed to hydrate persisted world", {
        error: String(error),
      });
    }
  }

  private purgeStale(): void {
    const now = Date.now();
    // Drop any active subscriber whose eye keepalive stopped arriving past
    // SUBSCRIBER_HEARTBEAT_TIMEOUT_MS (75 s — above Chrome/Brave's 60 s
    // background-tab timer throttle, yet still reaping abrupt Wi-Fi drops) so
    // a zombie socket can never hold the Host role indefinitely.
    for (const sub of [...this.subs]) {
      if (
        sub.active &&
        now - sub.lastHeartbeatAt > SUBSCRIBER_HEARTBEAT_TIMEOUT_MS
      ) {
        this.drop(sub);
      }
    }
    for (const id of findStaleEyeIds(
      this.eyes,
      now,
      EYE_MAX_AGE_MS,
      this.agentIds,
    )) {
      this.eyes.delete(id);
      const leave: EyeLeaveEventType = {
        v: WIRE_FORMAT_VERSION,
        type: "eyeLeave",
        id,
      };
      this.broadcast(leave);
    }
  }

  // --- One-time world setup ------------------------------------------------

  private initializeBoxes(): void {
    if (this.boxesInitialized || this.numberOfBoxes === 0) {
      this.boxesInitialized = true;
      return;
    }
    for (const box of buildInitialBoxes(this.numberOfBoxes, Date.now())) {
      if (!this.boxes.has(box.id)) {
        this.boxes.set(box.id, box);
        this.persistBox(box);
      }
    }
    this.boxesInitialized = true;
  }

  // Seeds any configured AI agents not already hydrated from SQLite.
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
      this.persistAgent(eye);
      this.broadcast(eye);
    }
  }
}
