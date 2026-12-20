# Backlog

Outstanding work and intentional gaps. Check here before "fixing" something that
is already a tracked, deliberate quirk. The patterns the code follows are in
[`ARCHITECTURE.md`](../ARCHITECTURE.md#patterns).

## Deliberate gaps (intentional — context, not bugs)

- **One shared world, by design.** All real-time state (eyes, boxes, agent
  memories, recent chat, hibernatable WebSockets, and usage budgets) lives in a
  single `EventHub` Durable Object resolved by `idFromName("global")`, backed by
  the DO's embedded SQLite storage (no external Redis or database needed) and
  hibernating at $0 when idle or empty. For multiple independent worlds, shard
  by DO name rather than adding a separate backing store.
- **Agent POV thumbnails are host-only.** Only the host renders each agent's
  offscreen view, so viewer clients display a `Host-only POV` badge in the
  `AIAgentViews` HUD — that redundant per-frame work is exactly what the host
  model removes.
- **`npm run dev` serves the UI only.** The real-time hub (`/api/events` + the
  DO) runs only under the Workers runtime; the Vite dev server proxies `/api`
  (including WebSockets) to a local `wrangler dev` (`npm run dev:worker`), or
  use `npm run preview` for the full runtime in one server.
- **Opt-in CI auto-deploy.** Production runs at `planeo.tre.systems` via
  `npm run deploy`; CI deploys automatically on pushes to `main` only when the
  `DEPLOY_ENABLED` repo variable is set to `"true"`.

## Outstanding work

Forward-looking roadmap across multi-agent intelligence, audiovisual presence,
and world richness:

### Phase 2 — Smarter 3-Agent Exploration & Conversation

- **Third AI agent (`Vega`).** Add Vega (warm, curious storyteller with its own
  Aura-1 voice) alongside Orion (explorer) and Nova (art critic), staggered at
  18 s per agent (~1 turn every 6 s) inside the existing 7,500 Neurons/24 h
  free-tier cap.
- **Contrasting personas & selective speech.** Replace the shared panic prompt
  with distinct temperaments, allow silent movement turns (`chatMessage: ""`),
  and add a server-side near-duplicate TTS guard.
- **Live spatial awareness in prompts.** Supply relative bearings/distances to
  other agents, nearby human visitors (by nickname), and art cubes so agents
  actively seek each other out and discuss shared sightings.

### Phase 3 — Audio & Visual Presence

- **3D spatialized voices.** Route agent MP3 playback through Web Audio
  `PannerNode` tied to each speaking eyeball's 3D world position.
- **Speaking halo & live captions.** Subtle emissive pulse on whichever eyeball
  is currently speaking plus a minimal subtitle line when chat is collapsed.
- **Pointer-drag look & 3-agent POV strip.** Canvas drag-to-look alongside
  keyboard/touch controls and compact 3-agent HUD layout.

### Phase 4 — Richer World & Accounts

- **Gallery atmosphere & landmarks.** Glowing arena ring, distance fog, and
  interactive landmarks/pedestals for agents and visitors to explore together.
- **Persistent visitor accounts.** Visitors can pick an optional nickname
  persisted in `sessionStorage`, while underlying client ids remain ephemeral
  per-tab `nanoid` ids.
