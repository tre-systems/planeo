// The one client-side door to POST /api/events. Endpoint, auth headers, and
// beacon-vs-fetch policy live here and nowhere else. (The server routes'
// writer is separate by design: it fetches the DO binding directly in
// src/server/ai.ts rather than going over public HTTP.)
import { log } from "./log";
import { worldWriteHeaders, worldWriteToken } from "./worldAuth";

const EVENTS_ENDPOINT = "/api/events";

// Fire-and-forget POST of an already-validated event. sendBeacon survives
// page unload but cannot carry the Authorization header, so it is only used
// when the world has no write token; otherwise fall back to a keepalive
// fetch that presents the token.
export const postWorldEvent = (
  payload: unknown,
  onError?: (error: unknown) => void,
): void => {
  const body = JSON.stringify(payload);
  if (!worldWriteToken() && navigator.sendBeacon) {
    navigator.sendBeacon(EVENTS_ENDPOINT, body);
    return;
  }
  fetch(EVENTS_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...worldWriteHeaders() },
    body,
    keepalive: true,
  }).catch((error) => onError?.(error));
};

// Heartbeat POST used for periodic 10 s presence keepalives. Uses fetch rather
// than sendBeacon so the client can read `{ subscribed }` from EventHub and
// self-heal immediately if the server dropped a half-open SSE stream.
export const postHeartbeatEvent = async (
  payload: unknown,
): Promise<{ subscribed?: boolean } | undefined> => {
  try {
    const response = await fetch(EVENTS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...worldWriteHeaders() },
      body: JSON.stringify(payload),
      keepalive: true,
    });
    if (!response.ok) return undefined;
    const data: unknown = await response.json();
    if (typeof data === "object" && data !== null && "subscribed" in data) {
      const sub = (data as { subscribed?: unknown }).subscribed;
      if (typeof sub === "boolean") return { subscribed: sub };
    }
    return {};
  } catch {
    return undefined;
  }
};

// Awaited POST that surfaces failures: non-2xx and network errors are logged
// with the human-readable `kind` woven in; `onError` lets a caller react.
export const postWorldEventChecked = async (
  payload: unknown,
  { kind, onError }: { kind: string; onError?: (msg: string) => void },
): Promise<void> => {
  try {
    const response = await fetch(EVENTS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...worldWriteHeaders() },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorData = await response.text();
      log.error("sse", `Failed to send ${kind} to server`, {
        status: response.status,
        body: errorData,
      });
      onError?.(`Server error sending ${kind}: ${response.status}`);
    }
  } catch (error) {
    log.error("sse", `Network error sending ${kind}`, {
      error: String(error),
    });
    onError?.(`Network error sending ${kind}`);
  }
};
