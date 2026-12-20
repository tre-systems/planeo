import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";

import App from "./App";

import "./styles.css";

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  // If a returning visitor already has an older Service Worker controlling the
  // page and a freshly deployed SW activates while they are still on the Start
  // screen, reload once so they immediately get the new bundle.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloadedForUpdate = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (
      hadController &&
      !reloadedForUpdate &&
      document.documentElement.dataset["planeoStarted"] !== "true"
    ) {
      reloadedForUpdate = true;
      window.location.reload();
    }
  });
  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
          void registration.update().catch(() => {});
        }
      });
    },
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
