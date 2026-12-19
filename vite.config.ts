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
        // Precache app shell, art textures, and Rapier WASM.
        globPatterns: ["**/*.{js,css,html,ico,png,jpg,jpeg,svg,wasm,json}"],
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
  server: {
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
});
