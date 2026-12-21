// EventHub Durable Object — the single authority for Planeo's shared real-time
// world. One instance (idFromName("global")) holds every connected client's
// hibernatable WebSocket, the physics boxes, persistent AI agents + rolling
// memory, recent chat, once-for-all-clients audio cache, and exact SQLite
// usage budgets.
//
// Bundled by Wrangler (not Vite), so it imports domain schemas from their
// specific files via relative paths — never "@/domain" or modules that read
// process.env at load time.
import { DurableObject } from "cloudflare:workers";

import {
  AgentMemoryStateSchema,
  type AgentMemoryState,
} from "../domain/agentMemory";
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
  type AgentMemoryEventType,
  type ChatMessageEventType,
  type EyeLeaveEventType,
  type EyeUpdateType,
} from "../domain/event";
import {
  EYE_MAX_AGE_MS,
  EYE_PURGE_INTERVAL_MS,
  TTS_AI_NEURON_RESERVE,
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
  startOfUtcDay,
  type HostCandidate,
} from "./eventHubLogic";
import { tokensEqual } from "./tokenCompare";
import {
  estimateAuraNeurons,
  getAuraSpeakerForAgent,
  isWorkersTtsAvailable,
  normalizeSpeechKey,
  prepareSpeechText,
  synthesizeAuraSpeech,
} from "./tts";

const ONE_HOUR_MS = 60 * 60 * 1000;
const MAX_WS_MESSAGE_BYTES = 16_384;

// Stored directly on each hibernatable WebSocket via serializeAttachment so
// client identity, Host priority, write authorization, and latest human eye
// survive Durable Object hibernation wakeups without SQLite writes per frame.
type WsAttachment = {
  clientId: string;
  connectedAt: number;
  active: boolean;
  aiReady: boolean;
  writeAuthorized: boolean;
  eye?: EyeUpdateType | undefined;
};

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

export interface GatherWorldResult {
  ok: true;
  boxes: number;
  agents: number;
}

type CachedAudioEntry = {
  audio: Uint8Array;
  mimeType: string;
  speaker: string;
};

export class EventHub extends DurableObject<Env> {
  private readonly eyes = new Map<string, EyeUpdateType>();
  private readonly boxes = new Map<string, BoxEventType>();
  private readonly agentMemories = new Map<string, AgentMemoryState>();
  private readonly recentChat: ChatMessageEventType[] = [];
  private readonly cooldowns = new Map<string, number>();
  private readonly audioCache = new Map<string, CachedAudioEntry>();
  // Reuse identical (speaker, normalizedText) clips without burning Aura-1 again.
  private readonly audioByTextKey = new Map<string, CachedAudioEntry>();
  private readonly inFlightAudio = new Map<string, Promise<AgentAudioResult>>();

  private boxesInitialized = false;
  private host: string | undefined;
  private nextConnectOrder = 0;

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

    // Answer lightweight client "ping" keepalives directly at the Cloudflare
    // edge without waking the hibernated Durable Object.
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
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
        CREATE TABLE IF NOT EXISTS agent_memory (
          agent_id TEXT PRIMARY KEY,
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
      this.restoreHibernatedSockets();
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
    const dayCutoff = startOfUtcDay(now);
    const pruneCutoff = Math.min(hourCutoff, dayCutoff);
    const {
      kind,
      hourlyLimit,
      dailyLimit,
      neuronDailyLimit = 0,
      estimatedNeurons = 0,
      cooldownKey,
      cooldownMs = 0,
    } = options;

    this.ctx.storage.sql.exec(
      "DELETE FROM usage_log WHERE ts < ?",
      pruneCutoff,
    );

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
    const dayCutoff = startOfUtcDay(now);
    const pruneCutoff = Math.min(hourCutoff, dayCutoff);

    this.ctx.storage.sql.exec(
      "DELETE FROM usage_log WHERE ts < ?",
      pruneCutoff,
    );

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
    options?: { cachedOnly?: boolean },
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
      this.rememberAudio(messageId, dbHit, msg.text);
      return { ok: true, ...dbHit, cached: true };
    }

    const textKey = this.buildAudioTextKey(msg.userId, msg.text);
    const phraseHit = textKey ? this.audioByTextKey.get(textKey) : undefined;
    if (phraseHit) {
      this.rememberAudio(messageId, phraseHit, msg.text);
      return { ok: true, ...phraseHit, cached: true };
    }

    // When a client requests cache-only playback (e.g., manual replay while
    // Voice Cap is active), never synthesize a new clip or spend Neurons.
    if (options?.cachedOnly) {
      return { ok: false, reason: "rate-limited" };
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

  // Owner RPC: pull drifted cubes and persistent AI agents back to the gallery
  // center with zero velocity while preserving chat, memories, and budgets.
  gatherWorld(): GatherWorldResult {
    const now = Date.now();
    const freshBoxes = buildInitialBoxes(this.numberOfBoxes, now);
    this.boxes.clear();
    for (const box of freshBoxes) {
      const rested: BoxEventType = { ...box, lv: [0, 0, 0], av: [0, 0, 0] };
      this.boxes.set(rested.id, rested);
      this.persistBox(rested);
      this.broadcast(rested);
    }
    this.boxesInitialized = true;

    const freshAgents = buildAgentSeedEyes(
      parseAgentsConfig(this.agentsConfig),
      this.totalAgents,
      EYE_Y_POSITION,
      now,
    );
    for (const eye of freshAgents) {
      this.eyes.set(eye.id, eye);
      this.persistAgent(eye);
      this.broadcast(eye);
    }

    if (this.host) {
      this.broadcast(
        buildHostEvent(
          this.host,
          this.boxes,
          parseAgentsConfig(this.agentsConfig),
        ),
      );
    }

    return { ok: true, boxes: freshBoxes.length, agents: freshAgents.length };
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
    // Reserve TTS_AI_NEURON_RESERVE Neurons for Gemma 4 brains/captions so
    // Aura-1 speech never starves agent reasoning before 00:00 UTC reset.
    const ttsNeuronCeiling = Math.max(
      0,
      limits.aiNeuronsDailyLimit - TTS_AI_NEURON_RESERVE,
    );
    const budget = this.consumeBudgetV2({
      kind: "tts",
      hourlyLimit: limits.ttsHourlyLimit,
      dailyLimit: limits.ttsDailyLimit,
      neuronDailyLimit: ttsNeuronCeiling,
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
    this.rememberAudio(msg.id, entry, msg.text);
    this.persistAudio(msg.id, entry, msg.timestamp);
    return { ok: true, ...entry, cached: false };
  }

  private buildAudioTextKey(agentId: string, rawText: string): string {
    const norm = normalizeSpeechKey(prepareSpeechText(rawText));
    if (!norm) return "";
    return `${getAuraSpeakerForAgent(agentId)}:${norm}`;
  }

  private rememberAudio(
    messageId: string,
    entry: CachedAudioEntry,
    rawText?: string,
  ): void {
    this.audioCache.set(messageId, entry);
    while (this.audioCache.size > MAX_PERSISTED_CHAT_MESSAGES) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.audioCache.delete(oldestKey);
    }
    if (rawText) {
      const textKey = `${entry.speaker}:${normalizeSpeechKey(prepareSpeechText(rawText))}`;
      if (textKey.length > entry.speaker.length + 1) {
        this.audioByTextKey.set(textKey, entry);
        while (this.audioByTextKey.size > 40) {
          const oldest = this.audioByTextKey.keys().next().value;
          if (oldest === undefined) break;
          this.audioByTextKey.delete(oldest);
        }
      }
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

  // --- HTTP & Hibernatable WebSocket entrypoints ---------------------------

  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET") {
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        return this.openWebSocket(request);
      }
      return new Response("Expected Upgrade: websocket", {
        status: 426,
        headers: { Upgrade: "websocket" },
      });
    }
    if (request.method === "POST") return this.handlePost(request);
    return new Response("Method not allowed", { status: 405 });
  }

  // One-shot cleanup alarm used ONLY when a socketless human eye was injected
  // via REST POST /api/events. Real WebSocket visitors never schedule periodic
  // alarms, allowing Cloudflare to hibernate this DO cleanly while idle.
  async alarm(): Promise<void> {
    this.purgeStaleSocketlessEyes();
    await this.scheduleAlarmIfSocketlessEyesExist();
  }

  private async scheduleAlarmIfSocketlessEyesExist(): Promise<void> {
    const socketClientIds = this.getConnectedClientIds();
    const hasSocketlessEye = [...this.eyes.keys()].some(
      (id) => !this.agentIds.has(id) && !socketClientIds.has(id),
    );
    if (!hasSocketlessEye) return;
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null) {
      await this.ctx.storage.setAlarm(Date.now() + EYE_PURGE_INTERVAL_MS);
    }
  }

  private openWebSocket(request: Request): Response {
    this.initializeBoxes();
    this.seedAgents();
    this.purgeStaleSocketlessEyes();

    const url = new URL(request.url);
    // `||` (not `??`): an empty `?id=` must also fall back, or "" becomes a
    // valid client id that can win host election while `if (this.host)`
    // suppresses the broadcast — freezing the simulation for everyone.
    const clientId = url.searchParams.get("id") || crypto.randomUUID();
    const active = url.searchParams.get("active") === "1";

    const requiredToken = (this.env.WORLD_WRITE_TOKEN as string) || "";
    let writeAuthorized = true;
    if (requiredToken) {
      const authHeader = request.headers.get("authorization") ?? "";
      const headerToken = authHeader.startsWith("Bearer ")
        ? authHeader.slice(7)
        : undefined;
      const queryToken = url.searchParams.get("token") ?? undefined;
      writeAuthorized =
        tokensEqual(headerToken, requiredToken) ||
        tokensEqual(queryToken, requiredToken);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);

    const now = Date.now();
    // Strictly increasing join timestamp guarantees deterministic oldest-wins
    // Host ordering even when two sockets connect in the same millisecond.
    const connectedAt = Math.max(now, this.nextConnectOrder + 1);
    this.nextConnectOrder = connectedAt;

    const attachment: WsAttachment = {
      clientId,
      connectedAt,
      active,
      aiReady: true,
      writeAuthorized,
    };
    server.serializeAttachment(attachment);

    // Replay current world state (eyes, boxes, agent memories, recent chat)
    // BEFORE host election so the joining client populates boxStore and
    // agentMemoryStore before any `host` handoff snapshot arrives.
    const socketIds = this.getConnectedClientIds();
    for (const eye of this.eyes.values()) {
      const refreshed =
        this.agentIds.has(eye.id) || socketIds.has(eye.id)
          ? { ...eye, t: now }
          : eye;
      this.sendTo(server, refreshed);
    }
    for (const box of this.boxes.values()) this.sendTo(server, box);
    for (const [agentId, memory] of this.agentMemories) {
      const memEvent: AgentMemoryEventType = {
        v: WIRE_FORMAT_VERSION,
        type: "agentMemory",
        agentId,
        memory,
      };
      this.sendTo(server, memEvent);
    }
    for (const chat of this.recentChat) this.sendTo(server, chat);

    const hostChanged = this.electHost();
    if (this.host && !hostChanged) {
      this.sendTo(
        server,
        buildHostEvent(
          this.host,
          this.boxes,
          parseAgentsConfig(this.agentsConfig),
        ),
      );
    }

    log.debug("hub", "websocket connected", {
      sockets: this.ctx.getWebSockets().length,
      host: this.host,
      active,
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (typeof message !== "string") return;
    if (message === "ping") {
      try {
        ws.send("pong");
      } catch {
        this.handleSocketDisconnect(ws);
      }
      return;
    }
    if (message.length > MAX_WS_MESSAGE_BYTES) return;

    const attachment = this.getAttachment(ws);
    if (!attachment) return;

    let payload: unknown;
    try {
      payload = JSON.parse(message);
    } catch {
      return;
    }

    const parsed = EventSchema.safeParse(payload);
    if (!parsed.success) return;

    const event = parsed.data;

    if (event.type === "hostStatus") {
      if (attachment.aiReady !== event.aiReady) {
        attachment.aiReady = event.aiReady;
        ws.serializeAttachment(attachment);
        this.electHost();
      }
      return;
    }

    if (!attachment.writeAuthorized) return;

    if (event.type === "eyeUpdate") {
      const validated = ValidatedEyeUpdatePayloadSchema.safeParse(event);
      if (!validated.success) return;

      const isAgent = this.agentIds.has(validated.data.id);
      // Prevent one browser socket from spoofing another human visitor's id.
      if (!isAgent && validated.data.id !== attachment.clientId) return;

      const merged = this.setEye(
        validated.data.id,
        validated.data.p,
        validated.data.l,
        validated.data.name,
      );
      if (!isAgent) {
        const newlyActive = !attachment.active;
        attachment.active = true;
        if (merged) attachment.eye = merged;
        ws.serializeAttachment(attachment);
        if (newlyActive) this.electHost();
      }
    } else if (event.type === "boxUpdate") {
      const validated = ValidatedBoxUpdatePayloadSchema.safeParse(event);
      if (!validated.success) return;
      this.setBox(
        validated.data.id,
        validated.data.p,
        validated.data.o,
        validated.data.lv,
        validated.data.av,
      );
    } else if (event.type === "chatMessage") {
      this.recordChatMessage(event);
      this.broadcast(event);
    } else if (event.type === "agentMemory") {
      if (!this.agentIds.has(event.agentId)) return;
      this.recordAgentMemory(event.agentId, event.memory);
      this.broadcast(event);
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
  ): Promise<void> {
    this.handleSocketDisconnect(ws);
    const safeCode =
      code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
    try {
      ws.close(safeCode, reason);
    } catch {
      // Socket is already closing/closed.
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.handleSocketDisconnect(ws);
    try {
      ws.close(1011, "Socket error");
    } catch {
      // Socket is already closing/closed.
    }
  }

  private getAttachment(ws: WebSocket): WsAttachment | null {
    try {
      const raw = ws.deserializeAttachment() as WsAttachment | null;
      if (raw && typeof raw.clientId === "string" && raw.clientId.length > 0) {
        return raw;
      }
      return null;
    } catch {
      return null;
    }
  }

  private getConnectedClientIds(excludeWs?: WebSocket): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === excludeWs) continue;
      const att = this.getAttachment(ws);
      if (att) ids.add(att.clientId);
    }
    return ids;
  }

  private getHostCandidates(excludeWs?: WebSocket): HostCandidate[] {
    const candidates: HostCandidate[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === excludeWs) continue;
      const att = this.getAttachment(ws);
      if (!att) continue;
      candidates.push({
        clientId: att.clientId,
        active: att.active,
        aiReady: att.aiReady,
        connectedAt: att.connectedAt,
      });
    }
    return candidates;
  }

  private sendTo(ws: WebSocket, msg: unknown): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      this.handleSocketDisconnect(ws);
    }
  }

  private broadcast(msg: unknown, excludeWs?: WebSocket): void {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === excludeWs) continue;
      try {
        ws.send(text);
      } catch {
        this.handleSocketDisconnect(ws);
      }
    }
  }

  private handleSocketDisconnect(ws: WebSocket): void {
    const attachment = this.getAttachment(ws);
    if (!attachment) {
      this.electHost(ws);
      return;
    }

    // Only remove the departing client's eyeball when no other open socket
    // shares the same clientId (avoids deleting on a rapid reconnect race) and
    // never remove persistent AI agents.
    const stillConnected = this.getConnectedClientIds(ws).has(
      attachment.clientId,
    );
    if (
      !stillConnected &&
      !this.agentIds.has(attachment.clientId) &&
      this.eyes.delete(attachment.clientId)
    ) {
      const leave: EyeLeaveEventType = {
        v: WIRE_FORMAT_VERSION,
        type: "eyeLeave",
        id: attachment.clientId,
      };
      this.broadcast(leave, ws);
    }

    log.debug("hub", "websocket disconnected", {
      clientId: attachment.clientId,
      remaining: Math.max(0, this.ctx.getWebSockets().length - 1),
    });
    this.electHost(ws);
  }

  // Elect the highest-priority host (oldest active & AI-ready socket, falling
  // back to oldest active, then oldest connected) and broadcast on change.
  private electHost(excludeWs?: WebSocket): boolean {
    const newHost = pickHost(this.getHostCandidates(excludeWs));
    if (newHost !== this.host) {
      this.host = newHost;
      if (this.host) {
        this.broadcast(
          buildHostEvent(
            this.host,
            this.boxes,
            parseAgentsConfig(this.agentsConfig),
          ),
          excludeWs,
        );
      }
      return true;
    }
    return false;
  }

  // --- POST: REST event ingestion (server AI broadcasts & external tests) ---

  private async handlePost(request: Request): Promise<Response> {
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
      const merged = this.setEye(
        validated.data.id,
        validated.data.p,
        validated.data.l,
        validated.data.name,
      );
      if (!this.agentIds.has(validated.data.id)) {
        const connected = this.syncRestEyeToSocket(validated.data.id, merged);
        if (!connected) {
          await this.scheduleAlarmIfSocketlessEyesExist();
        }
        return Response.json({ ok: true, subscribed: connected });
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
    } else if (event.type === "agentMemory") {
      if (!this.agentIds.has(event.agentId)) {
        return Response.json({ error: "Unknown agentId" }, { status: 400 });
      }
      this.recordAgentMemory(event.agentId, event.memory);
      this.broadcast(event);
    } else {
      // "box", "host", "eyeLeave", and "hostStatus" are not accepted via REST POST.
      return Response.json(
        { error: "Unsupported event type" },
        { status: 400 },
      );
    }

    return Response.json({ ok: true });
  }

  private syncRestEyeToSocket(
    clientId: string,
    eye: EyeUpdateType | null,
  ): boolean {
    let matched = false;
    let newlyActive = false;
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (!att || att.clientId !== clientId) continue;
      matched = true;
      if (!att.active) {
        att.active = true;
        newlyActive = true;
      }
      if (eye) att.eye = eye;
      ws.serializeAttachment(att);
    }
    if (newlyActive) this.electHost();
    return matched;
  }

  // --- State mutations + SQLite persistence --------------------------------

  private setEye(
    id: string,
    p: Vec3 | undefined,
    l: Vec3 | undefined,
    name: string | undefined,
  ): EyeUpdateType | null {
    const msg = mergeEye(this.eyes.get(id), { id, p, l, name }, Date.now());
    if (!msg) return null;
    this.eyes.set(id, msg);
    if (this.agentIds.has(id)) {
      this.persistAgent(msg);
    }
    this.broadcast(msg);
    return msg;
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

  private recordAgentMemory(agentId: string, memory: AgentMemoryState): void {
    this.agentMemories.set(agentId, memory);
    try {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO agent_memory (agent_id, state_json, updated_at) VALUES (?, ?, ?)",
        agentId,
        JSON.stringify(memory),
        Date.now(),
      );
    } catch (error) {
      log.warn("hub", "Failed to persist agent memory", {
        agentId,
        error: String(error),
      });
    }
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

      const memoryRows = this.ctx.storage.sql
        .exec<{ agent_id: string; state_json: string }>(
          "SELECT agent_id, state_json FROM agent_memory",
        )
        .toArray();
      for (const row of memoryRows) {
        if (!this.agentIds.has(row.agent_id)) continue;
        try {
          const parsed = AgentMemoryStateSchema.safeParse(
            JSON.parse(row.state_json),
          );
          if (parsed.success) {
            this.agentMemories.set(row.agent_id, parsed.data);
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

  // Reconstruct connected human eyeballs, connection order counter, and active
  // host from Hibernatable WebSocket attachments after DO wakeups.
  private restoreHibernatedSockets(): void {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (!att) continue;
      if (att.connectedAt > this.nextConnectOrder) {
        this.nextConnectOrder = att.connectedAt;
      }
      if (att.eye && !this.agentIds.has(att.clientId)) {
        this.eyes.set(att.clientId, { ...att.eye, t: now });
      }
    }
    this.host = pickHost(this.getHostCandidates());
  }

  private purgeStaleSocketlessEyes(): void {
    const now = Date.now();
    const protectedIds = new Set<string>(this.agentIds);
    for (const id of this.getConnectedClientIds()) {
      protectedIds.add(id);
    }
    for (const id of findStaleEyeIds(
      this.eyes,
      now,
      EYE_MAX_AGE_MS,
      protectedIds,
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
