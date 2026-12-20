# Backlog

Outstanding work and intentional gaps. Check here before "fixing" something that
is already a tracked, deliberate quirk. The patterns the code follows are in
[`ARCHITECTURE.md`](../ARCHITECTURE.md#patterns).

## Deliberate gaps (intentional — context, not bugs)

- **One shared world, by design.** All real-time state (eyes, boxes, recent chat,
  subscribers, and usage budgets) lives in a single `EventHub` Durable Object
  resolved by `idFromName("global")`, backed by the DO's embedded SQLite storage
  (no external Redis or database needed) and hibernating at $0 when empty. For
  multiple independent worlds, shard by DO name rather than adding a separate
  backing store.
- **Agent POV thumbnails are host-only.** Only the host renders each agent's
  offscreen view, so viewer clients display a `Host-only POV` badge in the
  `AIAgentViews` HUD — that redundant per-frame work is exactly what the host
  model removes.
- **`npm run dev` serves the UI only.** The real-time hub (`/api/events` + the
  DO) runs only under the Workers runtime; the Vite dev server proxies `/api`
  to a local `wrangler dev` (`npm run dev:worker`), or use `npm run preview`
  for the full runtime in one server.
- **Opt-in CI auto-deploy.** Production runs at `planeo.tre.systems` via
  `npm run deploy`; CI deploys automatically on pushes to `main` only when the
  `DEPLOY_ENABLED` repo variable is set to `"true"`.

## Outstanding work

Forward-looking enhancements across simulation sync, multi-agent play, and
infrastructure:

### Product / features

- **Richer agent behavior.** Agent-to-agent autonomous dialogue triggers and
  actions beyond `move` / `turn` (for example, pushing or inspecting specific
  art cubes).
- **Synced cube artwork.** Box colors and physics poses are server-authoritative;
  art image and face selection remain random per client.
- **Persistent visitor accounts.** Visitors can pick an optional nickname
  persisted in `sessionStorage`, while underlying client ids remain ephemeral
  per-tab `nanoid` ids.
- **SSE → WebSocket + DO hibernation.** A bidirectional transport with WebSocket
  hibernation would simplify disconnect detection further and reduce DO wall
  time while visitors are idle; evaluate when traffic warrants it.
