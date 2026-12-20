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
        // Precache app shell, art textures, and Rapier WASM (skip social OG image).
        globPatterns: ["**/*.{js,css,html,ico,png,jpg,jpeg,svg,wasm,json}"],
        globIgnores: ["og.jpg"],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: "index.html",
        // Never intercept Worker/Durable Object endpoints (SSE + billable POSTs).
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkOnly",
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
