# Architecture

Planeo is an interactive 3D web app where a human user and AI agents share one
space. The user walks a first-person camera around a 3D world (React Three
Fiber + Rapier physics); AI agents are rendered as floating eyeballs that see
the scene from their own viewpoint, decide how to move, and chat. Everyone's
positions, the AI chat, agent memories, and the physics cubes are synced between
browsers over Cloudflare Durable Object Hibernatable WebSockets.

This document is the comprehensive technical reference for how the running
system fits together. For known gaps and planned work see
[`docs/BACKLOG.md`](docs/BACKLOG.md); for the contributor/agent workflow see
[`AGENTS.md`](AGENTS.md).

![Planeo system overview](docs/diagrams/system-overview.png)

## The one thing that shapes everything: a single Durable Object authority

All cross-client state lives in **one Durable Object**, the `EventHub` in
[`src/server/eventHub.ts`](src/server/eventHub.ts). The Worker always resolves it
by the same name (`idFromName("global")`), so there is exactly one instance, and
it is the single authority for the shared world: every connected client's
hibernatable WebSocket, the physics boxes, persistent AI agents and rolling
memories, and recent chat history. Connected human eyeballs and Host priority
metadata live on each WebSocket attachment (`ws.serializeAttachment`) so they
survive Durable Object hibernation wakeups without SQLite writes per frame,
while durable world state — pushed cube poses (`world_boxes`), AI agent
positions (`world_agents`), rolling agent memory (`agent_memory`), the latest 20
chat messages (`chat_history`), cached speech clips (`chat_audio`), and the
AI/TTS budget ledger (`usage_log`) — persists in the Durable Object's embedded
SQLite storage so the world survives empty rooms and DO restarts (resetting cube
velocities to zero on cold start). Because `EventHub` uses `ctx.acceptWebSocket`
with edge `ping`/`pong` auto-response (`setWebSocketAutoResponse`), Cloudflare
hibernates the DO even while idle visitors stay connected, incurring $0 duration
when quiet. There is no external Redis, database, or pub/sub, and none is needed
— the Durable Object **is** the shared-state primitive. A broadcast reaches
every WebSocket on that one instance. To run multiple independent worlds you
would shard by DO name (one `idFromName(world)` per world); each is its own
isolated authority.

The DO owns the shared _state_, but the _simulation_ that produces it — the AI
agents' decisions and the cubes' physics — runs on exactly one client at a time,
the **host**. The DO elects the host using a deterministic 3-tier priority
sorted by join time (`connectedAt`): (1) oldest **active** foreground/unpaused
client (`active && aiReady`), (2) oldest active client even if idle/hidden so
physics never stops, (3) oldest pre-start client. Whenever the current host goes
hidden, pauses AI, hits 3-minute idle-pause (`hostStatus { aiReady: false }`),
or disconnects (`webSocketClose`), the DO re-elects immediately and broadcasts a
`host` event carrying box velocity handoff snapshots. Only the host drives the
agent loop and simulates the cubes; everyone else is a pure viewer. This keeps
the expensive, write-heavy work single-owner instead of every browser
redundantly driving — and fighting over — the same agents and boxes.

## Codebase map

| Path                       | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.html`               | The SPA document: metadata + PWA manifest, loads `src/main.tsx`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/main.tsx`             | React entry: mounts `App` under `StrictMode`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/App.tsx`              | `HomePage`. Mints a per-client `myId` (`nanoid(6)`), mounts the scene + chat UI, starts the text-chat and eye-sync hooks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/Scene.tsx` | React Three Fiber host: opens the WebSocket connection, gates on the start overlay, owns the human camera (clamped to `PLAYER_ARENA_RADIUS`) and keyboard controls, renders the world.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/components/`          | All client components: the R3F scene pieces (`Eye`/`Eyes`, `LocalPlayerEye`, `Box`, `AIAgentViews`, `StartOverlay`, `TouchControls`, `WorldStatusBar`, `AiAccessModal`) and the DOM chat UI (`ChatWindow`, `ChatMessage`, `ChatInput`, `ChatToggleButton`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/hooks/`               | `useEventSource` (WebSocket lifecycle + `hostStatus` yield), `useEyePositionReporting` (position out, pure rules in `eyePositionReport.ts`), `useEyesDataSynchronizer`, `useAIAgentController` (agent vision + decisions + persisted memory sync; host only), `SimulationTick` (`useSimulationTick.ts`), `useAiChat` (multi-agent text replies, routing in `aiChatRouting.ts`).                                                                                                                                                                                                                                                                                                                                                 |
| `src/server/eventHub.ts`   | The `EventHub` Durable Object: the single real-time authority (hibernatable WebSockets via `ctx.acceptWebSocket` + edge `ping`/`pong` auto-response, eyes, boxes, rolling agent memories, recent chat), SQLite persistence (`world_boxes`, `world_agents`, `agent_memory`, `chat_history`, `chat_audio`, `usage_log`), single-flight shared agent TTS (`getOrSynthesizeAgentAudio`), owner `gatherWorld()` RPC, global per-agent cooldowns, and combined AI/TTS call & Neuron budget RPCs (`consumeBudget` / `reconcileBudgetNeurons` / `getBudgetStatus`).                                                                                                                                                                     |
| `src/server/`              | The rest of the Wrangler-only server code: `routes.ts` (HTTP handlers for `/api/ai/*`, `GET /api/tts/:messageId`, `/api/auth/verify`, `/api/world/gather`), `auth.ts` (owner/Cloudflare Access/BYOK/public free-tier resolution), `tokenCompare.ts` (constant-time comparison), `workersAI.ts` (Cloudflare Workers AI `@cf/google/gemma-4-26b-a4b-it` client + Neuron accounting + JSON normalization), `tts.ts` (Cloudflare Workers AI `@cf/deepgram/aura-1` single-shot MP3 synthesis + speaker mapping + Neuron estimation), `ai.ts` (provider router + vision/action/chat), `googleAI.ts` (Gemini 3.5 Flash-Lite BYOK/owner client), `aiGuard.ts` (DO SQLite budgets + cadence), `aiDecisionPrompt.ts`, `eventHubLogic.ts`. |
| `worker.ts`                | The whole server: re-exports `EventHub`, routes `/api/events` (WebSocket upgrades + REST POST) to the DO, `GET /api/tts/:messageId`, `/api/ai/*`, and `/api/world/gather` to `src/server/routes.ts`, returns `405` on `POST /api/tts` and `404` on unknown `/api/*` paths, applies security headers, and serves the Vite-built SPA from `dist/` for everything else.                                                                                                                                                                                                                                                                                                                                                            |
| `src/lib/`                 | Client-side and shared helpers: `aiClient.ts` (typed wrappers for AI/TTS/world routes), `audioQueue.ts` (sequential browser audio queue + Start-gesture unlock + 45 s stall guard), `boxArtwork.ts` (deterministic Met Museum painting & vertical face per box id), `eyeAppearance.ts` (iris/label tints, display-name sanitization/storage, arrival spawn spread), `eyeMaterial.ts` (shared eyeball shader), `worldAuth.ts` (write token), `log.ts`, `retry.ts`, `exposeStore.ts`, `utils.ts`.                                                                                                                                                                                                                                 |
| `src/stores/`              | Zustand stores (see below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/domain/`              | Zod schemas and shared constants (the data contracts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `wrangler.jsonc`           | Worker config: `main = worker.ts`, the `EVENT_HUB` Durable Object binding + migration, the Workers AI (`AI`) binding, the `dist/` assets binding with SPA fallback, non-secret `vars`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `vite.config.ts`           | The client build (SPA → `dist/`), Workers-compatible PWA service worker (`vite-plugin-pwa`, bypassing `/api/*`), and the dev server proxy for `/api` to a running `wrangler dev`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## Patterns

Planeo is built from a small set of recurring patterns; naming them is the
fastest way to understand the code and the standard to hold new code to. Where
the code does not yet follow a pattern consistently, and patterns worth adopting,
are tracked in [`docs/BACKLOG.md`](docs/BACKLOG.md#pattern-consistency--gaps).

### Data & contracts

- **Schema is the source of truth.** Every domain type is `z.infer<typeof Schema>` —
  no hand-written parallel types; derived views use `Omit`/`Pick` on the inferred
  type rather than re-declaring fields (`RawEyeRecord` in `rawEyeEventStore`).
  [`src/domain/`](src/domain/).
- **Versioned tagged unions for variants.** Wire events carry a version
  discriminant (`v`, defaulted and pinned to `WIRE_FORMAT_VERSION` in
  `domain/common.ts`) so contract drift is rejected at both boundaries, and wire
  events and AI actions are discriminated unions keyed on `type`, giving
  exhaustive narrowing on both ends (`EventSchema` in `event.ts`,
  `AIActionSchema` in `aiAction.ts`).
- **Parse at the boundary.** Untrusted input is `safeParse`d where it enters the
  system and rejected on failure: incoming WebSocket frames and REST `POST`s on
  the DO, inbound WebSocket messages on the client, the LLM's JSON output,
  parsed secrets and config.
- **Egress self-validation.** Senders also `safeParse` their _own_ outbound
  payload before POSTing, so a client bug surfaces at the source as a logged
  schema error instead of a server 400 (`useEyePositionReporting`,
  `useAIAgentController`, `eventStore` senders).
- **The LLM's output is a schema.** The response is constrained-decoded against
  a Gemini `responseSchema` (`aiDecisionPrompt.ts`), then still validated
  against `AIResponseSchema` — zod owns the ranges `Schema` cannot express
  (`src/server/ai.ts`).
- **Refinements for cross-field rules.** Invariants like "at least one of `p`/`l`"
  live in a `.refine()`d schema, not handler code (`ValidatedEyeUpdatePayloadSchema`,
  `ValidatedBoxUpdatePayloadSchema`).
- **Compose + share.** Event schemas `.extend()` a base entity; a constant is
  promoted to `src/domain/` exactly when two runtimes must agree on it
  (`sceneConstants` for geometry, `realtimeConstants` for the purge clock and
  agent-view size); single-consumer constants stay local to their file.
- **One failure shape: `ActionResult`.** Every AI/TTS route returns
  `{ ok: true, value } | { ok: false, reason }` with a small closed set of
  reasons (`domain/actionResult.ts`), so callers can tell a refusal
  (`unauthorized`, `rate-limited` — back off) from an empty success or an
  upstream failure (`unavailable` — carry on). One helper resolver per lookup
  too: `senderDisplayName` in `domain/aiAgent.ts` is the only display-name
  fallback chain.

### Real-time & server

- **One Durable Object is the authority.** A single `idFromName("global")`
  instance owns all shared state; clients never hold authority.
- **Single simulation host, 3-tier priority with idle yield.** The DO elects the
  oldest active, AI-ready client (`active && aiReady`, falling back to oldest
  active, then oldest connected) as the one that runs the AI-agent loop and cube
  physics, broadcasting a `host` event on change; every other client renders the
  broadcast results as a viewer. When a host tab goes hidden, pauses AI, or hits
  3-minute idle-pause, it sends `hostStatus { aiReady: false }` so an active
  foreground visitor takes over seamlessly. On the client, host-only work gates
  on `isConnected && hostId === myId` — and `eventStore` nulls `hostId` on
  disconnect — so a disconnected ex-host halts instantly.
- **One Worker entry: route the APIs, serve the SPA.** `worker.ts` forwards
  `/api/events` (passing `101` WebSocket upgrades through untouched) to the DO,
  dispatches `/api/ai/*`, `GET /api/tts/:messageId`, and `/api/world/gather` to
  `src/server/routes.ts`, and serves the built SPA (`ASSETS` binding with SPA
  fallback) for everything else.
- **Hibernatable WebSockets with ordered state replay.** A connecting WebSocket
  is accepted via `ctx.acceptWebSocket(server)`, tagged with its `WsAttachment`
  (`clientId`, `connectedAt`, `active`, `aiReady`, `writeAuthorized`, latest
  `eye`) via `serializeAttachment`, and replayed current eyes, persisted boxes,
  persisted `agentMemory` states, and the latest 20 chat messages **before**
  host election runs so client stores hydrate before any `host` snapshot
  arrives. Native `webSocketClose` / `webSocketError` callbacks immediately emit
  `eyeLeave` and re-elect Host.
- **Zero-wakeup idle hibernation.** Edge `ping`/`pong` auto-response
  (`setWebSocketAutoResponse`) keeps client liveness probes from waking the DO,
  and no periodic housekeeping alarm runs while only WebSocket clients are
  connected (a one-shot alarm schedules only if a socketless REST `eyeUpdate`
  needs 30 s stale cleanup).
- **Last-write-wins partial merge + soft gallery bounds.** `setEye`/`setBox`
  merge incoming fields over existing state (`p ?? existing?.p`), clamp drifted
  cubes back inside `ARENA_RADIUS` (120) and rescue cubes below the floor, then
  store, persist (`world_boxes` / `world_agents`), and broadcast a complete
  message.
- **`src/server/` is the server boundary.** Everything under it is bundled
  only by Wrangler into the Worker, never by Vite into the client, and its
  only entry points are the explicit routes `worker.ts` wires up. Each route
  handler (`routes.ts`) is an anonymous POST endpoint and must carry its own
  guards; nothing in `src/server/` may be imported from client code.
- **Guarded billable surface.** Anything that can incur cost carries layered
  guards: strict auth separation (`auth.ts` isolates public `"free-tier"` callers
  exclusively to Workers AI and blocks them from paid Google APIs; owner
  passcode, Cloudflare Access RS256 JWTs, and BYOK `X-Gemini-Api-Key` are
  resolved in priority order), exact Durable Object SQLite hourly call, daily
  call, and combined daily Neuron budgets (`EventHub.consumeBudgetV2` across
  both Gemma 4 and Deepgram Aura-1 with pessimistic upfront Neuron reservation
  reconciled against `usage.neurons`), global DO per-agent cooldowns, a 64 KB
  image payload cap, single-attempt Workers AI calls (`enable_thinking: false`,
  bounded `max_tokens`, 240-char TTS cap), DO single-flight + SQLite BLOB +
  Cloudflare Edge Cache deduplication for shared agent speech
  (`GET /api/tts/:messageId` restricted exclusively to real AI agent messages in
  `recentChat`), and 3-minute client idle auto-pause + hidden-tab pause.
- **Bindings via the `env` parameter.** `worker.ts` threads the Worker `env`
  (the `EVENT_HUB` and `AI` bindings) into the route handlers and on into
  `src/server/ai.ts`; the DO reads config and `env.AI` from its injected `env`
  param. No ambient context — bindings always arrive as arguments.
- **Lazy singleton clients.** External clients are created once and cached (the
  Gemini client when BYOK/owner Gemini is used).
- **Retry paid external hops; single-shot free-tier inference.** Optional Gemini
  calls go through `retry()` (capped exponential backoff + jitter,
  `lib/retry.ts`). Cloudflare Workers AI calls (`workersAI.ts` and `tts.ts`) are
  intentionally single-attempt so transient errors never double-spend daily
  Neurons.
- **Degrade, don't die.** Optional capabilities fail to a quieter world, never a
  broken one: missing API keys leave a walkable world without agent thought or
  speech, `postChatMessageToEvents` is best-effort so a broken hub can't take
  down the AI loop, and malformed config falls back to defaults
  (`parseConfigInt`, `parseAgentsConfig`).
- **The host paces the agent loop; the server enforces the floor.** The 10 s
  per-agent staggered cadence (~1 agent decision every 5 s across 2 agents) is a
  client-side interval driven by `SimulationTick` on the host (halted when the
  tab is hidden or idle for 3 minutes, plus a 60 s back-off after a refusal);
  the global DO cooldown (`7.5 s` decision / `3 s` chat) and `aiGuard`'s fast
  floor make pacing a server invariant rather than a client courtesy.
- **Wrangler-bundled code imports relatively.** The whole server graph
  (`worker.ts` and everything under `src/server/`) is bundled by Wrangler, not
  Vite, so it imports domain schemas from specific files via relative paths —
  never `@/…` (the alias belongs to the Vite build) or any module that reads
  env at load.

### Client state & rendering

- **Zustand + immer stores**, one per concern ([`src/stores/`](src/stores/)).
- **Direct store fan-out.** `eventStore._handleMessage` narrows each WebSocket
  event and hands it straight to the store that owns it (`eyeUpdate →
rawEyeEventStore.setEye`, `eyeLeave → rawEyeEventStore.removeEye`,
  `chatMessage → communicationStore` with id deduplication and replay guards,
  `box → boxStore`, `agentMemory → agentMemoryStore`, `host → eventStore`). One
  mechanism, no listener registries.
- **Single bidirectional socket.** All browser world writes (`eyeUpdate`,
  `boxUpdate`, `chatMessage`, `hostStatus`, `agentMemory`) flow over the same
  authenticated WebSocket managed by `eventStore` (`?token=` carries optional
  `WORLD_WRITE_TOKEN` at upgrade time); server-to-DO broadcasts (`ai.ts`) and
  external tools continue to use `POST /api/events`.
- **Three-layer eye pipeline.** Network truth (`rawEyeEventStore`) → a synchronizer
  hook (`useEyesDataSynchronizer`) → animated render state (`eyesStore`); raw data
  and render/animation state never mix.
- **Single top-level animation tick.** `SimulationTick`
  (`hooks/useSimulationTick.ts`) owns one clamped `useFrame` loop mounted ahead
  of `Eyes` and `ServerDrivenBoxes`, advancing `eyesStore.updateEyeAnimations`,
  `boxStore.updateBoxAnimations`, and the host's `useAIAgentController` tick in
  order. Stores expose `update*Animations(delta)` that lerp current→target,
  normalized by `delta * 60` so speed is frame-rate independent.
- **Optimistic local update + server reconcile.** Local actions mutate immediately;
  the authoritative WebSocket echo overwrites later (and your own echo is dropped).
- **Rate-limited egress.** Every outbound update path is throttled or
  change-detected: eye reporting polls at 100 ms with rounded change-detection,
  a wall-clock 10 s forced refresh, and immediate re-announcement on WebSocket
  reconnect or tab visibility return; box updates pass pose thresholds and a
  per-box 300 ms trailing throttle; agent moves are bounded by the decision
  cadence.
- **Per-key resource maps.** Anything one-per-entity lives in a `Map`/`Record`
  keyed by entity id, created lazily and disposed on cleanup — per-box
  throttles, per-agent cameras/render targets/timers/locks, per-eye rigid-body
  refs. Never one shared instance where the keys can interfere.
- **Single-flight guards, keyed to their trigger.** Async work fired from loops
  takes an in-flight lock released in `finally` (`decisionProcessingLock`,
  `aiResponseInProgress`), and pending work is keyed to the event that caused
  it (`useAiChat` keys the reply to the human message id) so unrelated events
  can't cancel it.
- **Module-scope scratch objects.** Hot per-frame code reuses module-level
  scratch `Vector3`/`Quaternion`/canvas/pixel-buffer objects instead of
  allocating (`Eyes.tsx`, `Box.tsx`, `Scene.tsx`, `aiAgentCapture.ts`) — safe
  because the frame loop is synchronous.
- **Hooks are side-effect controllers.** `use*` hooks render nothing; they own the
  subscriptions, intervals, and frame loops, wired at the top of `App.tsx`/`Scene.tsx`.
- **Refs mirror the store** for per-frame, non-reactive objects (rigid bodies,
  render targets) so frame code never triggers re-renders.

### Cross-cutting

- **Determinism over stored state.** Stable mappings come from hashing inputs, not
  stored assignments (per-user TTS voice, per-box color).
- **Functional core, imperative shell.** Decision logic is extracted into pure,
  deterministic modules that take `now`/inputs as parameters and are unit-tested
  (`eventHubLogic.ts` split from the DO, `aiAgentMovement.ts`,
  `eyePositionReport.ts`, `eyePairing.ts`, `aiChatRouting.ts`, `agentMemory.ts`,
  `config.ts`, `utils.ts`, `retry.ts`); the stateful shells (the DO, hooks,
  stores) stay thin.
- **Structured logging, debug gated off in production.** All logging goes
  through `lib/log.ts` (one-line JSON with level + scope — greppable in
  Cloudflare observability); `log.debug` is compiled out of production builds.
  No raw `console.*` outside the logger.
- **Env-gated debug handles.** Stores attach to `window.__store` only outside
  production (or under `VITE_E2E`).
- **One technical reference.** This `ARCHITECTURE.md` is the comprehensive
  overview; `docs/BACKLOG.md` tracks gaps and forward work, and
  `AGENTS.md`/`CLAUDE.md` cover the workflow. Per-feature prose is folded in here
  rather than scattered across docs that drift out of sync with the code.

## Render & input

[`Scene.tsx`](src/components/Scene.tsx) opens the WebSocket connection via
`useEventSource(myId, isStarted)`, then gates rendering on `isStarted` lifted in `App.tsx`. Until
the user activates the `StartOverlay` button (optionally entering a nickname
persisted in `sessionStorage`), the atmospheric entry card is shown without
floating HUD chrome — the gate unlocks browser autoplay for agent speech. After
start it mounts a `<Canvas>` wrapped in an error boundary (spawned across a
deterministic arrival gallery around `[48, -11.9, 120]` via
`getPlayerSpawnPosition(myId)` so concurrent visitors never overlap inside one
another, `fov 75`, `near 1`, `far 2500`, `preserveDrawingBuffer: true`) with
`<Physics>`, `SimulationTick`, [`LocalPlayerEye`](src/components/LocalPlayerEye.tsx),
the world content, and the server-driven cubes, plus the responsive
`AIAgentViews` HUD, `WorldStatusBar` (including live online visitor count when
multiple humans are present), and touch controls on narrow/coarse-pointer
devices.

Every human visitor is rendered to all other browsers as a floating eyeball with
a subtle deterministic warm/cool iris tint and amber nickname label (distinct
from Orion's cyan and Nova's violet tints). Locally, `LocalPlayerEye` renders
the active player's own eyeball strictly on Three.js Layer `1`
(`LOCAL_AVATAR_LAYER = 1`) — invisible to the player's own Layer-0 first-person
camera, while enabled on Orion and Nova's POV `PerspectiveCamera`s so AI agents
can see the Host visitor too — backed by a kinematic `BallCollider` so the Host
can physically bump cubes just like Viewers do.

`CanvasContent` owns the human's first-person camera: smooth pointer-drag look
directly on the WebGL canvas (mouse and touch) plus WASD/QE/arrow-key controls,
integrated each frame with lerped velocity (`moveSpeed = 12`,
`acceleration = 0.05`, `dampingFactor = 0.9`, `rotationSpeedFactor = 0.5`).
Rotation is yaw-only and the camera's Y is locked to `EYE_Y_POSITION` (-11.9),
clamped radially within `PLAYER_ARENA_RADIUS` (160).

## Real-time layer (Hibernatable WebSockets)

![Planeo real-time data flow](docs/diagrams/realtime-data-flow.png)

The [`EventHub`](src/server/eventHub.ts) Durable Object both holds the world
state and serves the WebSocket + REST `/api/events` endpoint. [`worker.ts`](worker.ts)
is the Worker entry: it forwards `/api/events` straight to the one DO stub
(`idFromName("global")`, returning `101` WebSocket upgrades untouched), routes
`/api/ai/*`, `GET /api/tts/:messageId`, and `/api/world/gather` to
`src/server/routes.ts`, and serves the built SPA for every other request:

- **`GET /api/events?id=<clientId>[&token=<writeToken>]` (`Upgrade: websocket`)**
  upgrades to a Hibernatable WebSocket via `ctx.acceptWebSocket(server)` (plain
  HTTP GET without `Upgrade: websocket` returns `426`). On cold start or
  hibernation wakeup, the DO hydrates `world_boxes`, `world_agents`,
  `agent_memory`, and `chat_history` from SQLite and restores connected human
  eyeballs + join order from `ctx.getWebSockets()` attachments. On connect it
  replays current eyes, boxes, persisted agent memories, and up to 20 recent
  chat messages, then runs 3-tier Host election.
- **`webSocketMessage(ws, message)`** validates incoming JSON frames against
  `EventSchema`: `hostStatus` updates `attachment.aiReady` and triggers Host
  yield when a tab goes hidden or paused; write-authorized sockets may send
  `eyeUpdate` (enforcing `id === attachment.clientId` for humans), `boxUpdate`,
  `chatMessage`, and `agentMemory`. Plain `"ping"` frames are answered with
  `"pong"` directly at Cloudflare's edge via `setWebSocketAutoResponse` without
  waking the hibernated DO.
- **`webSocketClose` / `webSocketError`** immediately remove a departing human's
  eyeball (when no duplicate socket shares `clientId`), broadcast `eyeLeave`,
  and re-elect Host.
- **`POST /api/events`** remains available for server-side AI chat broadcasts
  (`src/server/ai.ts`) and external/test ingestion, validating against
  `EventSchema` and broadcasting to all connected WebSockets.
- **`POST /api/world/gather`** (owner/open only) invokes `EventHub.gatherWorld()`
  to pull drifted cubes and persistent AI agents back to the gallery center
  without erasing chat history, agent memories, or usage budgets.

On the client, `useEventSource` opens `ws(s)://<host>/api/events?id=<myId>`,
syncs `hostStatus { aiReady }` whenever visibility, pause, or idle-pause state
changes, sends `"ping"` every 20 s with a 10 s `"pong"` timeout + exponential
reconnect backoff, closes cleanly on `pagehide`/`beforeunload`, and probes
liveness on foreground return. `eventStore._handleMessage` `safeParse`s each
JSON frame and fans out directly to the owning store (`rawEyeEventStore`,
`communicationStore`, `boxStore`, `agentMemoryStore`, `eventStore`).
`useEyePositionReporting` polls the camera every 100 ms and sends `eyeUpdate`
frames over the WebSocket on rounded change, a 10 s forced refresh, and
reconnect/visibility restore. `useEyesDataSynchronizer` maps raw eye records
into the animated `eyesStore` for rendering and sweeps stale non-agent records
on the shared purge clock.

### Wire protocol

| `type`        | Direction       | Payload                                                                                      |
| ------------- | --------------- | -------------------------------------------------------------------------------------------- |
| `eyeUpdate`   | both            | `v`, `id`, `name?`, `p?` (position), `l?` (lookAt), `t`                                      |
| `eyeLeave`    | server → client | `v`, `id` (immediate removal of a departed human eyeball)                                    |
| `chatMessage` | both            | `v`, plus a `Message` (`id`, `userId`, `name?`, `text`, `timestamp`)                         |
| `box`         | server → client | `v`, `id`, `p`, `o` (orientation), `c` (color), `lv?` / `av?` (velocities), `t`              |
| `boxUpdate`   | client → server | `v`, `id`, `p?`, `o?`, `lv?` (linear velocity), `av?` (angular velocity) (drives `setBox`)   |
| `hostStatus`  | client → server | `v`, `aiReady` (triggers Host yield when hidden, paused, or idle-paused)                     |
| `agentMemory` | both            | `v`, `agentId`, `memory` (`AgentMemoryState`, persisted in DO SQLite `agent_memory`)         |
| `host`        | server → client | `v`, `hostId`, `boxes?` (pose + velocity handoff snapshot), `agents?` (authoritative roster) |

All inbound events accept omitted `v` as version `1` and reject mismatched
versions. The `host` event carries the authoritative `agents` array (synced into
`eventStore` and `domain/aiAgent.ts`) and per-box pose/velocity snapshots so
newly elected hosts resume dynamic physics without freezing or resetting.

### Physics

The world runs one Rapier `<Physics>` simulation. The cubes are simulated on the
**host** only: there each box is a `dynamic` rigid body, and
[`Box.tsx`](src/components/Box.tsx) transmits its pose and linear/angular
velocities (`lv`/`av`, rounded, plus a rest update when a moving box settles) as
`boxUpdate` events. On every other client the same boxes are `kinematicPosition`
bodies that follow the `box` events the host produces (lerped toward the target
by `boxStore.updateBoxAnimations`). The `RigidBody` is keyed on the host/viewer
role so it cleanly remounts when the host changes; on promotion, `eventStore`
hydrates the `host` event's box pose and velocity snapshots into `boxStore`
before flipping `hostId`, and each remounted dynamic body consumes and applies
its `lv`/`av` once. Eyes (users and agents) are `kinematicPosition` bodies with
a `BallCollider` (radius `EYE_RADIUS`): driven by input/AI rather than gravity,
but able to nudge the dynamic cubes.

Each cube also shows a piece of art on one randomly chosen face (the other five
keep the box color). The image and face are picked once per client with
`Math.random()` from a fixed set under [`public/art/`](public/art/) (Met Museum
Open Access, served locally) and held in `useState` — so, unlike the
server-authoritative color, the art is **not** synced across clients.

## AI agents

![Planeo AI agent decision loop](docs/diagrams/ai-agent-loop.png)

Agents default to **Orion** (`ai-agent-1`) and **Nova** (`ai-agent-2`), or
whatever `AI_AGENTS_CONFIG` defines ([`src/domain/aiAgent.ts`](src/domain/aiAgent.ts)).
Two backends can drive them ([`src/server/ai.ts`](src/server/ai.ts)):

- **Default (public free tier & owner):** Cloudflare Workers AI
  `@cf/google/gemma-4-26b-a4b-it` over the native `env.AI` binding
  ([`src/server/workersAI.ts`](src/server/workersAI.ts)) with
  `chat_template_kwargs: { enable_thinking: false }`, strict `json_schema`
  output (`max_tokens: 220` vision / `120` chat), and no retry loop. Override
  with `WORKERS_AI_MODEL`.
- **Optional BYOK / owner Gemini:** `gemini-3.5-flash-lite` with
  `ThinkingLevel.MINIMAL` via `@google/genai`
  ([`src/server/googleAI.ts`](src/server/googleAI.ts)), used when a visitor
  supplies `X-Gemini-Api-Key` or an owner sets `AI_PROVIDER=gemini` with
  `GOOGLE_AI_API_KEY` (override with `GOOGLE_TEXT_MODEL` / `GOOGLE_VISION_MODEL`).

### Vision + movement loop

[`useAIAgentController`](src/hooks/useAIAgentController.ts) runs inside the
Canvas through `SimulationTick`, returning a `tickAgents(now)` callback that
only does work on the elected **host** (the `hostId` from `eventStore` equals
this client's id); on every other client it early-returns, so each agent is
driven exactly once. For each agent (other than the local user) it allocates an
offscreen `PerspectiveCamera` and a `320×200` `WebGLRenderTarget`. On the host
the unified tick drives two cadences:

- **Visual update** every `100 ms` (~10 FPS): render the scene from the agent's
  eye, read + vertically flip the pixels into a JPEG data URL, and push it to
  `aiVisionStore` for the HUD thumbnail.
- **Decision** every `10 s` per agent (staggered 5 s apart across 2 agents,
  starting ~2.5 s after entry; paused when the tab is hidden or idle for 3 min),
  guarded by a per-agent in-flight lock: send the latest thumbnail (capped at
  64 KB), the last 10 chat messages, and the agent's self state (position,
  heading, compact `nearbySummary` spatial radar built by
  `hooks/agentSpatialContext.ts` with relative bearings/distances to nearby
  agents, human visitors, and colored art cubes, its last 5 actions, and a
  compact rolling `memorySummary` <= 400 chars built by `domain/agentMemory.ts`
  and synced to DO SQLite) to the Worker's `POST /api/ai/decision` route
  (through [`src/lib/aiClient.ts`](src/lib/aiClient.ts)), then apply the
  returned action locally — `move` translates along the forward vector by
  `distance × 10` (clamped inside `ARENA_RADIUS = 120`, gently turning gaze
  inward at the rim); `turn` rotates the look-at about Y by `degrees`. The new
  position and updated memory are reported back over WebSockets. A refusal
  (`unauthorized`/`rate-limited`) backs the agent off for 60 s and refreshes
  `/api/ai/status`.

[`generateAiActionAndChat`](src/server/ai.ts) is the server side, behind
`POST /api/ai/decision` ([`src/server/routes.ts`](src/server/routes.ts)). A
shared behavioral prefix plus per-agent persona (`buildAgentSystemInstruction`
in `aiDecisionPrompt.ts`: **Orion** the analytical explorer, **Nova** the witty
art critic, **Vega** the warm storyteller) goes in `systemInstruction`; the
dynamic turn (name, pose, spatial radar, rolling long-term memory, recent
actions, chat history, then the image) goes in the user content. Default
Workers AI calls constrain decoding via OpenAI-compatible `response_format`
`json_schema` (`enable_thinking: false`, `max_tokens: 240`, compact single
`amount` action normalized into `AIResponseSchema`); optional BYOK/owner Gemini
calls constrain decoding via Gemini `responseSchema` (`ThinkingLevel.MINIMAL`,
`temperature 0.4`, `maxOutputTokens 320`). Both paths validate the parsed JSON
against `AIResponseSchema` (`{ chatMessage?, memoryNote?, action }`), which
enforces the ranges and lengths JSON Schema cannot express. Routine
repositioning turns may emit `chatMessage: ""`, and server-side near-duplicate
suppression (`isNearDuplicateLine` in `src/server/tts.ts`) skips broadcasting
repetitive lines while still executing the movement action. Non-duplicate chat
messages are persisted and broadcast through `EventHub` via the `EVENT_HUB`
binding before returning the action. Pacing scales cleanly with roster size
(`max(12 s, agents.length × 6 s)` — `18 s` per agent with 3 agents, keeping a
steady ~6 s turn rhythm) backed by the DO's per-agent cooldown.

### Text chat replies

[`useAiChat`](src/hooks/useAiChat.ts) (page-level) watches the chat and routes
human messages across all configured agents via
[`aiChatRouting.ts`](src/hooks/aiChatRouting.ts): direct name mentions pick the
mentioned agent(s) in order (capped at 2), group prompts ("both", "everyone",
"you two", etc.) elicit staggered replies from up to 2 agents (`1500–2500 ms`
and `3900–5100 ms`), and general messages rotate round-robin away from the last
responder. Each request passes the agent's rolling `memorySummary` from
`agentMemoryStore` and a per-agent `systemInstruction` so replies stay in
character without impersonating peers. Pending replies are keyed to the human
message id, so agent chatter arriving in the meantime doesn't cancel them.

## Audio / TTS

Agent speech runs by default on Cloudflare Workers AI **`@cf/deepgram/aura-1`**
([`src/server/tts.ts`](src/server/tts.ts)), synthesized **at most once globally**
for all viewers through [`EventHub.getOrSynthesizeAgentAudio`](src/server/eventHub.ts)
behind `GET /api/tts/:messageId` ([`src/server/routes.ts`](src/server/routes.ts)):

- **Distinct voices per agent:** `ai-agent-1` (**Orion**) maps to Deepgram's
  `orion` voice, `ai-agent-2` (**Nova**) maps to `luna`, `ai-agent-3` (**Vega**)
  maps to `athena`, and any additional configured agents hash deterministically
  across the remaining 9 Aura-1 speakers.
- **Exactly-once global synthesis & caching:** `GET /api/tts/:messageId` checks
  Cloudflare Edge Cache (`caches.default`, 24 h immutable TTL) first, then calls
  `EventHub.getOrSynthesizeAgentAudio(messageId)`. Inside the single global DO,
  only real AI agent messages in `recentChat` are eligible (arbitrary-text
  `POST /api/tts` returns `405` and human messages return `404`, preventing
  open-proxy abuse). Concurrent viewer requests await one shared in-flight
  Promise, identical `(speaker, normalizedText)` phrases reuse cached MP3 bytes
  without re-synthesizing, and new MP3s (capped at 240 input chars, single
  attempt) are stored in the 20-entry `chat_audio` SQLite BLOB cache + DO memory
  cache.
- **Shared free-tier Neuron budget:** Each Aura-1 synthesis atomically reserves
  Neurons (`ceil(chars * 1.45)`, ~6% above Cloudflare's 1,364 Neurons/1k chars
  list rate) inside the same 24-hour DO SQLite `usage_log` ceiling as Gemma 4
  (`7,500` combined Neurons/24h, plus `100`/hr and `200`/24h TTS clip caps),
  keeping total Workers AI spend strictly inside the 10,000 free Neurons/day
  allowance.
- **3D spatialized playback, speaking halo & live captions:** Clicking
  `Click to Start` primes a shared `HTMLAudioElement` wired into a Web Audio
  HRTF `PannerNode` via [`audioQueue.ts`](src/lib/audioQueue.ts) (with plain
  stereo fallback), updated every frame inside `SimulationTick` to match the
  player camera's listener pose and the active speaker eyeball's 3D position.
  [`ChatMessage.tsx`](src/components/ChatMessage.tsx) automatically fetches and
  queues live AI agent utterances (skipping historical replays) so Orion, Nova,
  and Vega speak sequentially without overlapping, while updating
  `communicationStore.activeSpeech` to light up a pulsing 3D halo in
  [`Eye.tsx`](src/components/Eye.tsx) and a clickable bottom-center subtitle
  pill in [`LiveCaptions.tsx`](src/components/LiveCaptions.tsx) whenever chat is
  collapsed (including muted sessions). Each message caches its decoded MP3 blob
  locally for instant Replay, exposes playback status/controls (`Voice`, `Stop`,
  `▶ Play`, `↻ Replay`), and syncs with the one-click `Voice On` / `Muted`
  toggle in both `WorldStatusBar` and `ChatWindow`. Human visitor messages stay
  text-only unless manually clicked, using free browser `window.speechSynthesis`.
  Disabled when build-time `VITE_TTS_ENABLED` or server `TTS_ENABLED` is
  `"false"`.

## State (Zustand stores)

| Store                | Holds                                                                                                                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `communicationStore` | Chat messages, UI flags (`isChatVisible`, input focus, `isSpeechMuted`), and `unreadCount`.                                                                                                                                                                                         |
| `eventStore`         | The WebSocket connection (`ping`/`pong` watchdog + backoff), authoritative `agents` roster, direct fan-out (including `host` handoff hydration), and outbound senders (`sendEyeUpdate`, `sendChatMessage`, `sendHostStatus`, `sendAgentMemory`, per-box throttled `sendBoxUpdate`). |
| `rawEyeEventStore`   | Raw per-id eye records (`p`, `l`, `t`) straight off WebSockets.                                                                                                                                                                                                                     |
| `eyesStore`          | The rendered/animated eyes (Three `Vector3`/`ShaderMaterial`, opacity, scale, mutual proximity pairing via `eyePairing.ts`).                                                                                                                                                        |
| `boxStore`           | Animated cube state (current/target position + orientation, pending handoff velocity snapshot, color), lerped each frame.                                                                                                                                                           |
| `agentMemoryStore`   | Per-agent rolling memory (last 5 actions, evicted counters, explored XZ bounds, notes) shared between `useAIAgentController` and `useAiChat`.                                                                                                                                       |
| `aiControlStore`     | Runtime AI auth mode (`owner`/`byok`/`free-tier`/`open`/`denied`), active provider/model, session-only passcode/BYOK key, Durable Object call & Neuron telemetry, manual pause, and 3-minute idle auto-pause.                                                                       |
| `aiVisionStore`      | The latest agent-view thumbnails for the HUD.                                                                                                                                                                                                                                       |

### Eye lifecycle

Each eye (a user or agent) animates through a small state machine in `eyesStore`
— fading in on arrival, fading out when its updates stop:

```mermaid
stateDiagram-v2
    [*] --> appearing: syncEyes sees a new id
    appearing --> visible: opacity reaches 1
    visible --> disappearing: id missing from the latest sync
    disappearing --> appearing: id reappears
    disappearing --> [*]: opacity reaches 0 (removed)
```

## Domain schemas

Zod 4 validates the shared contracts; ordinary objects strip unknown fields and
validation failures retain the flattened form/field error envelope.

[`src/domain/`](src/domain/) holds the Zod contracts: `aiAction` (the
`move`/`turn`/`none` action union and the `AIResponse` the vision model must
return — `turn` is clamped to 1–45°), `message`, `event` (the WebSocket union),
`box`, `aiAgent` (config parsing + defaults), plus `sceneConstants`
(`EYE_RADIUS 8`, `EYE_Y_POSITION -11.9`, `ARENA_RADIUS 120`, `PLAYER_ARENA_RADIUS 160`, ground at -20) and `common`
(`Vec3Schema`).

## Configuration

Secrets (`GOOGLE_AI_API_KEY`, `AI_ACCESS_TOKEN`, `WORLD_WRITE_TOKEN`) are
optional and set with `wrangler secret put <NAME>` (or `.dev.vars` locally,
copied from [`.dev.vars.example`](.dev.vars.example)). The non-secret world
config lives in [`wrangler.jsonc`](wrangler.jsonc) `vars`. The `VITE_*`
variables are build-time: Vite inlines them into the client bundle from
`.env`/`.env.local` (or the shell) at `vite build`.

| Variable                      | Required | Purpose                                                                                                                                                                                                 | Set via          | Default                         |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------- |
| `GOOGLE_AI_API_KEY`           | no       | Optional Gemini API key (owner/open sessions only; never used by public free-tier callers).                                                                                                             | secret           | —                               |
| `AI_AGENTS_CONFIG`            | no       | JSON array of `{ id, displayName }` agents. The DO broadcasts the parsed roster on `host` events so connected clients stay synchronized; set `VITE_AI_AGENTS_CONFIG` for matching pre-connect defaults. | `wrangler.jsonc` | Orion + Nova + Vega             |
| `VITE_AI_AGENTS_CONFIG`       | no       | Optional build-time JSON matching `AI_AGENTS_CONFIG` before the WebSocket `host` event arrives.                                                                                                         | `.env` at build  | Orion + Nova + Vega             |
| `TOTAL_AGENTS`                | no       | How many agents get eye positions.                                                                                                                                                                      | `wrangler.jsonc` | `0`                             |
| `NUMBER_OF_BOXES`             | no       | Physics cubes to spawn.                                                                                                                                                                                 | `wrangler.jsonc` | `5`                             |
| `VITE_TTS_ENABLED`            | no       | Set to `"false"` to build a client that never requests agent speech.                                                                                                                                    | `.env` at build  | enabled                         |
| `TTS_ENABLED`                 | no       | Server-side TTS kill switch: `"false"` disables `GET /api/tts/:messageId`.                                                                                                                              | secret/env       | enabled                         |
| `WORKERS_AI_MODEL`            | no       | Cloudflare Workers AI model id for default vision/chat inference.                                                                                                                                       | secret/env       | `@cf/google/gemma-4-26b-a4b-it` |
| `WORKERS_AI_TTS_MODEL`        | no       | Cloudflare Workers AI model id for shared agent speech synthesis.                                                                                                                                       | secret/env       | `@cf/deepgram/aura-1`           |
| `AI_PROVIDER`                 | no       | Optional owner/open override (`"gemini"` selects `GOOGLE_AI_API_KEY` instead of Workers AI).                                                                                                            | secret/env       | `workers-ai`                    |
| `GOOGLE_TEXT_MODEL`           | no       | Gemini model for BYOK / owner text chat.                                                                                                                                                                | secret/env       | `gemini-3.5-flash-lite`         |
| `GOOGLE_VISION_MODEL`         | no       | Gemini model for BYOK / owner vision decisions.                                                                                                                                                         | secret/env       | `gemini-3.5-flash-lite`         |
| `AI_PUBLIC_FREE_TIER`         | no       | Enables public free-tier Workers AI on `/api/ai/*` and `GET /api/tts/:messageId` (strictly isolated from paid Gemini).                                                                                  | `wrangler.jsonc` | `"true"`                        |
| `AI_REQUIRE_AUTH`             | no       | Keeps server Gemini fail-closed (`"false"` allows open local use when no tokens are set).                                                                                                               | `wrangler.jsonc` | `"true"`                        |
| `AI_ACCESS_TOKEN`             | no       | Runtime owner passcode unlocking owner server features (Gemini when configured).                                                                                                                        | secret           | —                               |
| `CF_ACCESS_TEAM_DOMAIN`       | no       | Cloudflare Access team domain for RS256 JWT verification (`Cf-Access-Jwt-Assertion`).                                                                                                                   | secret/env       | —                               |
| `CF_ACCESS_AUD`               | no       | Cloudflare Access application audience tag paired with `CF_ACCESS_TEAM_DOMAIN`.                                                                                                                         | secret/env       | —                               |
| `WORLD_WRITE_TOKEN`           | no       | Full write gate: only bearers may POST events or invoke owner routes.                                                                                                                                   | secret           | open sandbox                    |
| `VITE_WORLD_WRITE_TOKEN`      | no       | Optional build-time write token for private/OBS host builds only (never for public sites).                                                                                                              | `.env` at build  | —                               |
| `RATE_LIMIT_AI_HOURLY`        | no       | Rolling 1-hour hard cap for server AI calls (Durable Object SQLite).                                                                                                                                    | `wrangler.jsonc` | `200`                           |
| `RATE_LIMIT_AI_DAILY`         | no       | Rolling 24-hour hard cap for server AI calls (Durable Object SQLite).                                                                                                                                   | `wrangler.jsonc` | `400`                           |
| `RATE_LIMIT_AI_NEURONS_DAILY` | no       | Rolling 24-hour combined hard cap for Workers AI Neurons across Gemma 4 + Deepgram Aura-1 (stays 2,500 below Cloudflare's 10,000 free Neurons/day tier).                                                | `wrangler.jsonc` | `7500`                          |
| `RATE_LIMIT_TTS_HOURLY`       | no       | Rolling 1-hour hard cap for newly synthesized shared agent TTS clips (Durable Object SQLite).                                                                                                           | `wrangler.jsonc` | `100`                           |
| `RATE_LIMIT_TTS_DAILY`        | no       | Rolling 24-hour hard cap for newly synthesized shared agent TTS clips (Durable Object SQLite).                                                                                                          | `wrangler.jsonc` | `200`                           |

### Cost & write protection

Planeo enforces multi-layer cost ceilings ([`src/server/auth.ts`](src/server/auth.ts),
[`src/server/workersAI.ts`](src/server/workersAI.ts), [`src/server/aiGuard.ts`](src/server/aiGuard.ts),
[`src/server/tts.ts`](src/server/tts.ts)):

- **Free-tier Workers AI isolation:** With `AI_PUBLIC_FREE_TIER="true"`, public
  visitors run Orion & Nova on Cloudflare Workers AI
  (`@cf/google/gemma-4-26b-a4b-it` + `@cf/deepgram/aura-1`) with
  `enable_thinking: false`, bounded `max_tokens`, a 64 KB image payload cap, a
  240-char TTS cap, and single-attempt inference (no retry burn). Public callers
  can never fall back to `GOOGLE_AI_API_KEY`.
- **Exact Durable Object SQLite call + combined Neuron caps:** `EventHub`
  persists `usage_log (id, kind, ts, neurons)` in DO SQLite (safely migrated
  online via `PRAGMA table_info`), enforces rolling hourly/24h caps for AI
  (`200`/`400`) and TTS (`100`/`200`), a combined `7,500` Neurons/24h hard ceiling
  across vision, chat, and speech (2,500 Neurons below Cloudflare's 10,000 free
  Neurons/day tier), and global per-agent cooldowns (`7.5 s` decision / `3 s`
  chat). Each vision/chat call deducts a pessimistic Neuron reservation _before_
  inference and reconciles to Cloudflare's exact `usage.neurons` once complete;
  each Aura-1 clip reserves `ceil(chars * 1.45)` Neurons and is cached in DO
  SQLite + Edge Cache so repeat/concurrent viewers never spend additional
  Neurons.
- **BYOK overflow & owner unlock:** Visitors can supply their own Gemini key via
  `X-Gemini-Api-Key` (`sessionStorage`-only) to use `gemini-3.5-flash-lite` or
  continue after the shared daily free cap is spent. Owners can unlock server
  Gemini (when configured) via `AI_ACCESS_TOKEN` or Cloudflare Access (`CF_ACCESS_*`).
- **Idle & hidden-tab auto-pause:** `aiControlStore` pauses the host loop after
  3 minutes without human interaction, and `useAIAgentController` skips LLM
  calls whenever `document.hidden` is true or before the Start overlay is
  dismissed.
- **Full write gate (optional):** Setting `WORLD_WRITE_TOKEN` additionally gates
  `POST /api/events`, turning unauthenticated visitors into read-only
  spectators.

## Build & deploy

The client is a **Vite + React SPA**: `vite build` compiles it into `dist/`
(including a Workbox service worker `sw.js` generated by `vite-plugin-pwa`,
which precaches the app shell/art/WASM while keeping `/api/*` `NetworkOnly` and
out of `navigateFallback`), and the **Cloudflare Worker** serves it through the
`ASSETS` binding with single-page-app fallback. [`vite.config.ts`](vite.config.ts)
configures the client build, PWA plugin, and dev proxy;
[`wrangler.jsonc`](wrangler.jsonc) configures the Worker — `main` is
[`worker.ts`](worker.ts), with the `EVENT_HUB` Durable Object binding plus its
`new_sqlite_classes` migration, the `dist/` assets directory, and the non-secret
`vars`.

- `npm run dev` — Vite dev server (<http://localhost:5173>) with hot reload.
  It serves the UI and proxies `/api` to a Worker on port 8787 — run
  `npm run dev:worker` (`wrangler dev`) alongside it for a live `EventHub`.
- `npm run preview` — `vite build && wrangler dev` (<http://localhost:8787>).
  Runs the full Workers runtime locally with remote Workers AI (`wrangler login`
  required) and the `EventHub` DO.
- `npm run preview:local` — `vite build && wrangler dev --local --var AI_WORKERS_AI_DISABLED:true`.
  100% offline local runtime for DO, physics, WebSockets, and Playwright CI without
  Cloudflare credentials.
- `npm run deploy` — `vite build && wrangler deploy`.
- `npm run cf-typegen` — `wrangler types`; rerun after editing `wrangler.jsonc`.

CI is [`.github/workflows/ci.yml`](.github/workflows/ci.yml): a `check` job
(`npm run verify:ci`) gates every push and PR, an `e2e` job runs the full
Playwright suite against `wrangler dev` in parallel, and a `deploy` job ships to
Cloudflare via [`cloudflare/wrangler-action`](https://github.com/cloudflare/wrangler-action)
on push to `main` when the `DEPLOY_ENABLED` repo variable is `"true"` (with
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets). Production runs
live at <https://planeo.tre.systems> (deployed via `npm run deploy` or CI when
`DEPLOY_ENABLED` is enabled).
