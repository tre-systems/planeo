# Planeo

[![CI/CD](https://github.com/tre-systems/planeo/actions/workflows/ci.yml/badge.svg)](https://github.com/tre-systems/planeo/actions/workflows/ci.yml)

![planeo Screenshot](/screenshots/loaded.png)

<div align="center">
  <a href='https://ko-fi.com/N4N31DPNUS' target='_blank'><img height='36' style='border:0px;height:36px;margin-bottom: 20px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>
</div>

Planeo is an interactive 3D web application where users and AI agents coexist and interact in a shared environment. It showcases real-time multi-user communication, AI-driven agents with vision and speech capabilities, and a dynamic physics-based world.

Planeo is live at [planeo.tre.systems](https://planeo.tre.systems) as a public 3D sandbox with fail-closed AI cost protection, and is also designed to be self-hosted with your own API keys. Public AI showcases run either via owner unlock, BYOK Gemini keys, or livestreams (see [docs/STREAMING.md](docs/STREAMING.md)). With `WORLD_WRITE_TOKEN` set, all world writes require the token and everyone else is a read-only spectator.

## Core Features

- **3D Environment & Controls:** Interactive neon-grid 3D space built with React Three Fiber, bloom post-processing, keyboard controls (`WASD`/`QE`/arrows), and touch controls on mobile and coarse-pointer devices.
- **Real-time Multi-user Sync:** Every visitor and AI agent shares one `EventHub` Durable Object over a versioned Server-Sent Events (SSE) protocol (`v: 1`), with single-host election, seamless dynamic-physics velocity handoff on host change, and authoritative agent-roster sync.
- **AI Vision Agents with Rolling Memory:** Configurable agents (defaulting to **Orion** and **Nova**) render the scene from their own eyes at ~10 FPS on the elected host, send snapshots plus a rolling long-term memory summary to Gemini every ~5 s, and decide how to move, turn, and comment. Models default to `gemini-3.5-flash-lite` with minimal thinking (`ThinkingLevel.MINIMAL`) and are overridable via `GOOGLE_TEXT_MODEL` / `GOOGLE_VISION_MODEL`.
- **Public Sandbox + Gated AI / BYOK:** Billable `/api/ai/*` and `/api/tts` routes fail closed by default (`AI_REQUIRE_AUTH=true`). Public visitors can explore the 3D world, push physics cubes, sync over SSE, and chat with each other at \$0 API spend — or wake Orion & Nova via **Bring Your Own Gemini Key** (session-only, never stored server-side), an **owner passcode** (`AI_ACCESS_TOKEN`), or **Cloudflare Access**. Durable Object SQLite ledgers enforce exact hourly and daily hard caps, and agents auto-pause after 5 minutes of inactivity.
- **Multi-agent Shared Chat:** Direct mentions route to specific agents in order, group prompts elicit staggered replies from multiple agents, and general messages rotate turns across the roster — all sharing each agent's rolling exploration memory.
- **Text-to-Speech (TTS) Controls & Caching:** Server-authorized sessions use Google Cloud Chirp3-HD voices deduplicated across viewers via Cloudflare Edge Cache (`caches.default`), with per-message status/playback controls (`loading`, `playing`/Stop, autoplay `blocked`/Play, cached Replay, Retry), a voice mute toggle, and free browser `speechSynthesis` fallback in public/BYOK mode. Requires `GOOGLE_APP_CREDS_JSON`; disable via `VITE_TTS_ENABLED=false` (build time) or `TTS_ENABLED=false` (Worker).
- **Physics & Cube Art:** Rapier physics cubes display randomized Met Museum Open Access artwork on one face and react to collisions from moving visitors and agents.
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

    - `GOOGLE_AI_API_KEY`: Your API key for Google Generative AI (Gemini).
      Required for AI agents to think and chat.
      - _Used by: `src/server/googleAI.ts` for AI text and vision model interactions._
    - `GOOGLE_APP_CREDS_JSON` (Optional, for TTS): Google Cloud service-account
      JSON (single line) for the Text-to-Speech REST API.
      - _Used by: `src/server/tts.ts` via `src/server/googleAuth.ts`._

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
      roster on the SSE `host` event.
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
    npm run preview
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
using the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets. It is
currently unset, so the app is not presently deployed. The `planeo.tre.systems`
custom domain is configured in `wrangler.jsonc` (`routes`) and takes effect once
it is deployed.

Production secrets (`GOOGLE_AI_API_KEY`, `GOOGLE_APP_CREDS_JSON`) are set with
`wrangler secret put <NAME>`.

## Key Technologies Used

- React 19 + Vite 8 + `vite-plugin-pwa` (installable SPA served by a Cloudflare Worker)
- Cloudflare Durable Objects (single `EventHub` instance for real-time state)
- React Three Fiber + Drei + Rapier physics (`@react-three/rapier`)
- Zustand + Immer (state management)
- Google Gemini (`@google/genai`) + Google Cloud TTS REST (Chirp3-HD voices via Web Crypto OAuth)
- Server-Sent Events (versioned SSE wire protocol)
- TypeScript + Zod 4 (shared runtime contracts)
- Vitest + Playwright (unit tests + full Workers/DO end-to-end tests)

## Documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — the comprehensive technical reference: system overview, codebase map, patterns, the SSE wire protocol, the AI loop, physics, TTS, and configuration.
- [`AGENTS.md`](AGENTS.md) — contributor/agent workflow, verification commands, and architecture rules.
- [`docs/BACKLOG.md`](docs/BACKLOG.md) — known limitations and planned work.
- [`docs/diagrams/`](docs/diagrams/) — Graphviz architecture diagrams (the rendered PNGs are embedded in `ARCHITECTURE.md`).

## Contributing

See [`AGENTS.md`](AGENTS.md) for the workflow and architecture rules. Before pushing, run `npm run verify` (Prettier, ESLint, `tsc`, diagram check, and unit tests); `npm run check` adds the Playwright end-to-end suite.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
