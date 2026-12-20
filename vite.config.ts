import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// Builds the SPA into dist/, which the Worker serves via its assets binding.
// `vite dev` proxies /api to a running `wrangler dev` (port 8787) so the UI
// hot-reloads against the real EventHub Durable Object.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      // public/manifest.json stays the single source of truth served by ASSETS.
      manifest: false,
      injectRegister: false,
      workbox: {
        // Activate freshly deployed Service Workers immediately and claim open
        // tabs so returning visitors never stay stuck on a stale HTML shell.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // Precache static hashed assets, art textures, and Rapier WASM — keep
        // index.html out of Cache-First precache so online reloads always load
        // the latest Worker deployment (NetworkFirst below provides offline fallback).
        globPatterns: ["**/*.{js,css,ico,png,jpg,jpeg,svg,wasm,json}"],
        globIgnores: ["og.jpg"],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: null,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ request }) => request.mode === "navigate",
            handler: "NetworkFirst",
            options: {
              cacheName: "planeo-pages",
              networkTimeoutSeconds: 3,
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    // Rapier WASM is intentionally bundled into its own long-term vendor chunk.
    chunkSizeWarningLimit: 3200,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "rapier-vendor",
              test: /node_modules\/(@dimforge|@react-three\/rapier)/,
              priority: 30,
            },
            {
              name: "three-vendor",
              test: /node_modules\/(three|@react-three|postprocessing|troika)/,
              priority: 20,
            },
            {
              name: "react-vendor",
              test: /node_modules\/(react|react-dom|zustand|immer|zod|scheduler)/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        ws: true,
      },
    },
  },
});
