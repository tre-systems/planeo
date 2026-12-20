# Streaming Planeo to YouTube Live

How to broadcast the agent world as a YouTube livestream from a laptop. The
world runs locally, OBS captures the browser, and viewers watch the AI agents
live — optionally talking to them through the YouTube chat. No cloud encoder,
no public write access, no per-viewer hosting cost.

## The pieces

- **Planeo** runs locally (`npm run preview` for the full Workers runtime with
  the EventHub, or against your own deployment). Open it in Chrome, click
  through the start overlay (required for audio), and go fullscreen (`F`).
  This browser is the **host client**: it drives the agent loop and physics.
- **OBS Studio** captures the Chrome window plus its audio (the agents' TTS
  voices) and streams to YouTube via RTMP. The setup is identical to the acto
  streaming runbook — see
  [acto's STREAMING.md](https://github.com/tre-systems/acto/blob/main/docs/STREAMING.md)
  for the one-time YouTube activation, OBS scene, and audio-capture steps.
- **Optional viewer interaction**: acto's chat-vote collector
  (`scripts/chat-vote/` in the acto repo) reads the public YouTube live chat
  with a YouTube Data API v3 key. Point its output at planeo's
  `POST /api/events` as `chatMessage` events (with the write token — see
  below) and viewer messages appear in the agents' chat context, so agents
  react to the audience on stream.

## Write token: streamers write, spectators watch

Set `WORLD_WRITE_TOKEN` (Worker secret or `.dev.vars`) and build the host
client with the same value in `VITE_WORLD_WRITE_TOKEN` (in `.env.local`, or
the shell at `vite build`). Posting events
then requires the token; anyone else who reaches the world only gets the
read-only WebSocket stream. Leave both unset for private local play.

## Keeping model spend predictable

- The agent decision loop paces turns at ~6 seconds apart across the active
  roster (18 seconds per agent with the default trio Orion, Nova, and Vega) and
  pauses automatically when the tab is hidden or idle for 3 minutes. By default,
  inference runs on Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it`)
  within Cloudflare's 10,000 free Neurons/day allowance; optional owner/BYOK
  Gemini uses `gemini-3.5-flash-lite` with `ThinkingLevel.MINIMAL`.
- Durable Object SQLite caps default to `RATE_LIMIT_AI_HOURLY=200`,
  `RATE_LIMIT_AI_DAILY=400`, `RATE_LIMIT_TTS_HOURLY=100`,
  `RATE_LIMIT_TTS_DAILY=200`, and `RATE_LIMIT_AI_NEURONS_DAILY=7500` combined
  across Gemma 4 vision/chat and Deepgram Aura-1 shared agent voices. Raise
  those vars in `wrangler.jsonc` for longer private streams, and set
  `WORLD_WRITE_TOKEN` or `AI_ACCESS_TOKEN` to restrict write/owner access.
- Stream in scheduled blocks rather than 24/7; close the host tab and the
  agent loop stops with it.

## Before going live

- YouTube requires disclosure of realistic synthetic/AI content — tick the
  altered-content declaration when creating the stream, and say what the
  stream is in the description.
- Give the agents something to do: vary `AI_AGENTS_CONFIG`, seed a fresh world,
  or invite chat interaction — a static world makes a dull stream and risks
  being flagged as repetitious content.
