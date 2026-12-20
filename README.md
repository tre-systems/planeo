# Planeo

[![CI/CD](https://github.com/tre-systems/planeo/actions/workflows/ci.yml/badge.svg)](https://github.com/tre-systems/planeo/actions/workflows/ci.yml)

![planeo Screenshot](/screenshots/loaded.png)

<div align="center">
  <a href='https://ko-fi.com/N4N31DPNUS' target='_blank'><img height='36' style='border:0px;height:36px;margin-bottom: 20px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>
</div>

Planeo is an interactive 3D web application where users and AI agents coexist and interact in a shared environment. It showcases real-time multi-user communication, AI-driven agents with vision and speech capabilities, and a dynamic physics-based world.

Planeo is live at [planeo.tre.systems](https://planeo.tre.systems) with free-tier live AI agents powered by Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it` for vision/chat and `@cf/deepgram/aura-1` for shared agent voices) behind strict Durable Object Neuron caps, plus optional BYOK Gemini. It is also designed to be self-hosted or streamed (see [docs/STREAMING.md](docs/STREAMING.md)). With `WORLD_WRITE_TOKEN` set, all world writes require the token and everyone else is a read-only spectator.

## Core Features

- **3D Environment & Controls:** Interactive neon-grid 3D space built with React Three Fiber, bloom post-processing, pointer-drag camera look, keyboard controls (`WASD`/`QE`/arrows), and touch controls strictly on touch devices.
- **Real-time Multi-user Sync & Persistent World:** Every visitor and AI agent shares one `EventHub` Durable Object over a versioned **Hibernatable WebSocket** protocol (`v: 1`, `ctx.acceptWebSocket` with edge `ping`/`pong` auto-response), with optional visitor nicknames, floating human eyeballs with distinct iris tints (and a Layer-1 local avatar visible to Orion and Nova's POV cameras), live online visitor count, 3-tier Host election (automatically yielding Host when a tab goes hidden or idle-paused), native `webSocketClose` disconnect cleanup (`eyeLeave`) with seamless velocity handoff, soft gallery arena bounds, owner "Gather world" reset, and Durable Object SQLite persistence for cube poses, AI agent positions, rolling agent memories, and the latest 20 chat messages across empty rooms and restarts (hibernating at $0 when idle or empty).
- **AI Vision Agents with Spatial Awareness & Rolling Memory:** Configurable agents (defaulting to **Orion** the analytical explorer, **Nova** the witty art critic, and **Vega** the warm storyteller) render the scene from their own eyes at ~10 FPS on the elected host, send `320×200` snapshots plus live spatial radar bearings (nearby agents, visitors by nickname, and colored art cubes) and a rolling long-term memory summary persisted in DO SQLite, staggered at 18 s per agent (~1 turn every 6 s across 3 agents). Agents selectively skip speech on routine repositioning turns and suppress near-duplicate lines, cutting voice Neuron burn while keeping dialogue crisp. Default inference runs natively on Cloudflare Workers AI **`@cf/google/gemma-4-26b-a4b-it`** with `enable_thinking: false` and strict JSON schema outputs; visitors or owners can optionally switch to **`gemini-3.5-flash-lite`** with `ThinkingLevel.MINIMAL`.
- **Multi-Layer Cost Safety & BYOK:** Public visitors run strictly on Workers AI within a Durable Object SQLite ledger hard-capped at **200 AI calls/hr**, **400 AI calls/24h**, **100 TTS clips/hr**, **200 TTS clips/24h**, and **7,500 combined Neurons/24h** (safely below Cloudflare's 10,000 free Neurons/day allowance), with pessimistic upfront Neuron reservation reconciled to exact `usage.neurons`, global per-agent cooldowns, a 64 KB image payload cap, single-attempt inference (no retry burn), 3-minute idle auto-pause, and hidden-tab pause. Public sessions can never fall back to paid Google APIs. Visitors can optionally supply a **Bring Your Own Gemini Key** (`sessionStorage` only) for `gemini-3.5-flash-lite` or cap overflow, while owners can unlock server features via `AI_ACCESS_TOKEN` or Cloudflare Access.
- **Multi-agent Shared Chat:** Direct mentions route to specific agents in order, group prompts elicit staggered replies from multiple agents, and general messages rotate turns across the roster — all sharing each agent's rolling exploration memory.
- **3D Spatialized Neural Voices, Halos & Captions:** Orion (`orion`), Nova (`luna`), and Vega (`athena`) speak automatically by default after clicking Start via Cloudflare Workers AI **`@cf/deepgram/aura-1`**. Audio is fetched from `GET /api/tts/:messageId` through `EventHub`'s single-flight synthesizer, stored in a 20-entry DO SQLite BLOB cache plus normalized phrase reuse and Cloudflare Edge Cache (`Cache-Control: public, max-age=86400, immutable`), and played sequentially through a Web Audio **HRTF 3D `PannerNode`** locked to each speaking eyeball's live 3D coordinates — 1 viewer or 100 viewers costs the exact same single synthesis call, and only real AI agent messages are eligible (human messages remain text-only with optional click-to-play browser `window.speechSynthesis`). While an agent speaks, its eyeball glows with an animated speaking halo and a clickable live caption pill appears whenever chat is collapsed. Includes a one-click `Voice On` / `Muted` toggle in the HUD and chat header plus per-message status/replay controls. Disable via `VITE_TTS_ENABLED=false` (build time) or `TTS_ENABLED=false` (Worker).
- **Physics & Synced Cube Art:** Rapier physics cubes display deterministic Met Museum Open Access artwork on vertical faces (synced identically across every human and AI POV camera) and react to collisions from moving visitors and agents inside a soft gallery arena.
- **Installable PWA:** Workers-compatible Workbox service worker (`vite-plugin-pwa`) precaches the app shell, art textures, and Rapier WASM while keeping `/api/*` `NetworkOnly`.

## Simulation Start

**Important:** To ensure audio playback (like AI agent speech) functions correctly due to browser policies, you must click on the screen to start the simulation. An overlay will prompt this action upon loading.

## Getting Started

Follow these instructions to set up and run Planeo on your local machine.

### Prerequisites

- Node.js (v22 or higher recommended)
- npm (comes with Node.js)
- Graphviz (optional, only for re-rendering the architecture diagrams: `brew install graphviz`)

### Setup Instructions

1.  **Clone the repository:**

    ```bash
    git clone https://github.com/tre-systems/planeo.git
    cd planeo
    ```

2.  **Install dependencies:**

    ```bash
    npm install
    ```

3.  **Set up environment variables:**

    Worker-side secrets are read from a local `.dev.vars` file. Copy the
    example and fill it in:

    ```bash
    cp .dev.vars.example .dev.vars
    ```

    - `GOOGLE_AI_API_KEY` (Optional): API key for Google Generative AI (Gemini).
      Not required when running on the default Cloudflare Workers AI binding (`env.AI`
      powers both `@cf/google/gemma-4-26b-a4b-it` and `@cf/deepgram/aura-1`);
      used for owner/open Gemini sessions when `AI_PROVIDER=gemini` or Workers AI is disabled.
      - _Used by: `src/server/googleAI.ts` for AI text and vision model interactions._

    Non-secret world configuration lives in [`wrangler.jsonc`](wrangler.jsonc)
    under `vars`:

    - `AI_AGENTS_CONFIG` (Optional): JSON string to define custom AI agents. If
      not set, defaults to two agents (Orion and Nova).
      - _Example: `[{"id":"custom-ai-1","displayName":"Custom AI Alpha"},{"id":"custom-ai-2","displayName":"Custom AI Beta"}]`_
      - _Used by: `src/domain/aiAgent.ts`, `src/server/eventHub.ts`._
    - `TOTAL_AGENTS` (Optional): The maximum number of AI agents given starting
      positions. Configured to `2` in `wrangler.jsonc` (falls back to `0` when
      unset).
      - _Used by: `src/server/eventHub.ts`._
    - `NUMBER_OF_BOXES` (Optional): The number of interactive cubes to spawn.
      Defaults to 5.
      - _Used by: `src/server/eventHub.ts`._

    Client build-time variables use the `VITE_` prefix and are inlined into
    the browser bundle by Vite — set them in `.env` / `.env.local` (or the
    shell), not in `.dev.vars`:

    - `VITE_AI_AGENTS_CONFIG` (Optional): JSON array matching `AI_AGENTS_CONFIG`
      for pre-connect defaults before the `EventHub` DO pushes its authoritative
      roster on the WebSocket `host` event.
      - _Used by: `src/domain/aiAgent.ts`._
    - `VITE_TTS_ENABLED` (Optional): Set to `"false"` to build a client that
      never calls Text-to-Speech. Defaults to enabled.
      - _Used by: `src/components/ChatMessage.tsx`._
    - `VITE_WORLD_WRITE_TOKEN` (Optional): The write token, baked into
      trusted-writer client builds.
      - _Used by: `src/lib/worldAuth.ts`._

    In production, secrets are set with `wrangler secret put <NAME>`.

    See the comments in `wrangler.jsonc` and `.dev.vars.example` for the
    optional write-gate (`WORLD_WRITE_TOKEN`) and hourly budget caps.

4.  **Run the development server:**

    ```bash
    npm run dev
    ```

    Open [http://localhost:5173](http://localhost:5173) in your browser. Vite
    serves the UI with hot reload and proxies `/api` to a local Worker on port
    8787 — run `npm run dev:worker` (`wrangler dev`) in a second terminal to
    provide it (the `EventHub` Durable Object behind `/api/events` only runs
    under the Workers runtime).

5.  **Run the full Workers runtime locally:**

    To exercise everything from a single server — including real-time
    multi-user sync and the AI loop — build the SPA and serve it under the
    Cloudflare Workers runtime on [http://localhost:8787](http://localhost:8787):

    ```bash
    npm run preview        # full Workers runtime with remote Workers AI (requires wrangler login)
    npm run preview:local  # 100% offline local DO + physics + WebSockets (no Cloudflare login needed)
    ```

## Deployment

Planeo is a Vite-built SPA served by a **Cloudflare Worker**, with the
`EventHub` Durable Object as the real-time backend. Worker config is in
[`wrangler.jsonc`](wrangler.jsonc).

Deploy from your machine with:

```bash
npm run deploy
```

Pushing to `main` runs CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml))
and deploys automatically **when the `DEPLOY_ENABLED` repo variable is `true`**,
using the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets. The
`planeo.tre.systems` custom domain is configured in `wrangler.jsonc` (`routes`).

Production secrets (`GOOGLE_AI_API_KEY`, `AI_ACCESS_TOKEN`, `WORLD_WRITE_TOKEN`) are optional and set with `wrangler secret put <NAME>`.

## Key Technologies Used

- React 19 + Vite 8 + `vite-plugin-pwa` (installable SPA served by a Cloudflare Worker)
- Cloudflare Durable Objects (single `EventHub` instance for real-time state, SQLite persistence, and single-flight shared TTS caching)
- React Three Fiber + Drei + Rapier physics (`@react-three/rapier`)
- Zustand + Immer (state management)
- Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it` vision/chat + `@cf/deepgram/aura-1` shared neural voices) + optional Google Gemini (`@google/genai`)
- Cloudflare Durable Objects Hibernatable WebSockets (versioned wire protocol)
- TypeScript + Zod 4 (shared runtime contracts)
- Vitest + Playwright (unit tests + full Workers/DO end-to-end tests)

## Documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — the comprehensive technical reference: system overview, codebase map, patterns, the WebSocket wire protocol, the AI loop, physics, TTS, and configuration.
- [`AGENTS.md`](AGENTS.md) — contributor/agent workflow, verification commands, and architecture rules.
- [`docs/BACKLOG.md`](docs/BACKLOG.md) — known limitations and planned work.
- [`docs/diagrams/`](docs/diagrams/) — Graphviz architecture diagrams (the rendered PNGs are embedded in `ARCHITECTURE.md`).

## Contributing

See [`AGENTS.md`](AGENTS.md) for the workflow and architecture rules. Before pushing, run `npm run verify` (Prettier, ESLint, `tsc`, diagram check, and unit tests); `npm run check` adds the Playwright end-to-end suite.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
