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
  `AIAgentViews` HUD (while still letting any viewer click a card to glide their
  camera over to that agent) — that redundant per-frame work is exactly what the
  host model removes.
- **`npm run dev` serves the UI only.** The real-time hub (`/api/events` + the
  DO) runs only under the Workers runtime; the Vite dev server proxies `/api`
  (including WebSockets) to a local `wrangler dev` (`npm run dev:worker`), or
  use `npm run preview` for the full runtime in one server.
- **Opt-in CI auto-deploy.** Production runs at `planeo.tre.systems` via
  `npm run deploy`; CI deploys automatically on pushes to `main` only when the
  `DEPLOY_ENABLED` repo variable is set to `"true"`.

## Outstanding work

Forward-looking ideas once the core gallery loop is running smoothly:

- **Synced live POV thumbnails for non-host viewers.** Optionally cache the
  host's already-captured 320×200 vision frames in `EventHub` so non-host
  viewers can also preview each agent's latest viewpoint.
- **Interactive visitor cube nudges.** Let visitors click/tap a nearby cube to
  give it a synced physics nudge onto the Central Plinth alongside Orion, Nova,
  and Vega.
- **Persistent visitor accounts.** Visitors can currently pick an optional
  nickname persisted in `sessionStorage`, while underlying client ids remain
  ephemeral per-tab `nanoid` ids.
