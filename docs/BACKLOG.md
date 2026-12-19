# Backlog

Outstanding work and intentional gaps. Check here before "fixing" something that
is already a tracked, deliberate quirk. The patterns the code follows are in
[`ARCHITECTURE.md`](../ARCHITECTURE.md#patterns).

## Deliberate gaps (intentional — context, not bugs)

- **One shared world, by design.** All real-time state (eyes, boxes, subscribers)
  lives in a single `EventHub` Durable Object resolved by `idFromName("global")` —
  in-memory and ephemeral, no external store needed. For multiple worlds, shard by
  DO name rather than adding a backing store.
- **Agent POV thumbnails are host-only.** Only the host renders each agent's
  offscreen view, so viewer clients display a `Host-only POV` badge in the
  `AIAgentViews` HUD — that redundant per-frame work is exactly what the host
  model removes.
- **`npm run dev` serves the UI only.** The real-time hub (`/api/events` + the
  DO) runs only under the Workers runtime; the Vite dev server proxies `/api`
  to a local `wrangler dev` (`npm run dev:worker`), or use `npm run preview`
  for the full runtime in one server.
- **Auto-deploy paused.** CI deploys only when the `DEPLOY_ENABLED` repo variable
  is `true` (currently unset). The `planeo.tre.systems` custom domain is already
  configured in `wrangler.jsonc` and takes effect once deploy is re-enabled.

## Outstanding work

Forward-looking enhancements across simulation sync, multi-agent play, and
infrastructure:

### Product / features

- **Richer agent behavior.** Agent-to-agent autonomous dialogue triggers and
  actions beyond `move` / `turn` (for example, pushing or inspecting specific
  art cubes).
- **Synced cube artwork.** Box colors and physics poses are server-authoritative;
  art image and face selection remain random per client.
- **User-to-user chat UX.** Human visitors share the same chat stream, though
  identities and presence indicators are minimal.
- **Persistent profiles.** Identities are ephemeral `nanoid` ids today.
- **SSE → WebSocket + DO hibernation.** A bidirectional transport with hibernation
  would cut idle cost and simplify egress; evaluate when traffic warrants it.
- **Bundle splitting.** The main Three.js/Rapier chunk exceeds Vite's default
  500 kB warning threshold; split heavy 3D dependencies when optimizing cold
  load.
