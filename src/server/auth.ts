// Request authorization for AI and TTS routes.
//
// Access modes (evaluated in order):
// - Valid owner bearer token (AI_ACCESS_TOKEN / WORLD_WRITE_TOKEN) or
//   Cloudflare Access RS256 JWT -> "owner" (AI + optional server TTS)
// - Visitor-supplied X-Gemini-Api-Key header (BYOK, Gemini routes only) -> "byok"
// - Public free-tier Workers AI when AI_PUBLIC_FREE_TIER === "true" and
//   allowPublicFreeTier is enabled -> "free-tier" (Workers AI Gemma 4 ONLY,
//   never paid Google APIs or /api/tts, strictly Neuron-capped in the DO)
// - Self-host open mode when AI_REQUIRE_AUTH === "false" and no owner tokens
//   are configured -> "open"
// - Otherwise -> "denied" (fail-closed)
import { tokensEqual } from "./tokenCompare";

export type AiAuthMode = "owner" | "byok" | "free-tier" | "open" | "denied";

export interface AiAuthResolution {
  mode: AiAuthMode;
  byokApiKey?: string;
}

export interface AuthEnvLike {
  AI_ACCESS_TOKEN?: string | undefined;
  WORLD_WRITE_TOKEN?: string | undefined;
  AI_REQUIRE_AUTH?: string | undefined;
  AI_PUBLIC_FREE_TIER?: string | undefined;
  CF_ACCESS_TEAM_DOMAIN?: string | undefined;
  CF_ACCESS_AUD?: string | undefined;
}

const MAX_BYOK_KEY_LENGTH = 256;
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;

interface JwkKey extends JsonWebKey {
  kid?: string;
}

const jwksCache = new Map<string, { fetchedAt: number; keys: JwkKey[] }>();

export const extractBearerToken = (headers: Headers): string | undefined => {
  const auth = headers.get("authorization") ?? "";
  return auth.startsWith("Bearer ")
    ? auth.slice(7).trim() || undefined
    : undefined;
};

export const extractByokKey = (headers: Headers): string | undefined => {
  const raw = headers.get("x-gemini-api-key")?.trim();
  if (!raw || raw.length > MAX_BYOK_KEY_LENGTH) return undefined;
  return raw;
};

export const matchesOwnerToken = (
  provided: string | undefined,
  env: AuthEnvLike,
): boolean => {
  if (!provided) return false;
  const aiToken = env.AI_ACCESS_TOKEN || "";
  const worldToken = env.WORLD_WRITE_TOKEN || "";
  if (aiToken && tokensEqual(provided, aiToken)) return true;
  if (worldToken && tokensEqual(provided, worldToken)) return true;
  return false;
};

const base64UrlToUint8Array = (input: string): Uint8Array<ArrayBuffer> => {
  const padded =
    input.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

const fetchAccessJwks = async (teamDomain: string): Promise<JwkKey[]> => {
  const normalized = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const cached = jwksCache.get(normalized);
  if (cached && Date.now() - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }
  const response = await fetch(`https://${normalized}/cdn-cgi/access/certs`);
  if (!response.ok) return [];
  const data = (await response.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(normalized, { fetchedAt: Date.now(), keys });
  return keys;
};

// Verify a Cloudflare Access JWT (RS256) using Web Crypto when CF_ACCESS_*
// variables are configured.
export const verifyCloudflareAccessJwt = async (
  jwt: string | null,
  env: AuthEnvLike,
): Promise<boolean> => {
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const expectedAud = env.CF_ACCESS_AUD?.trim();
  if (!jwt || !teamDomain || !expectedAud) return false;

  try {
    const parts = jwt.split(".");
    if (parts.length !== 3) return false;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(
      new TextDecoder().decode(base64UrlToUint8Array(headerB64)),
    ) as { alg?: string; kid?: string };
    const payload = JSON.parse(
      new TextDecoder().decode(base64UrlToUint8Array(payloadB64)),
    ) as { aud?: string | string[]; exp?: number };

    if (header.alg !== "RS256" || !header.kid) return false;
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) {
      return false;
    }
    const audList = Array.isArray(payload.aud)
      ? payload.aud
      : payload.aud
        ? [payload.aud]
        : [];
    if (!audList.includes(expectedAud)) return false;

    const keys = await fetchAccessJwks(teamDomain);
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return false;

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signature = base64UrlToUint8Array(sigB64);
    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signature,
      signingInput,
    );
  } catch {
    return false;
  }
};

export const authorizeAiRequest = async (
  headers: Headers,
  env: AuthEnvLike,
  options: { allowByok: boolean; allowPublicFreeTier?: boolean },
): Promise<AiAuthResolution> => {
  const bearer = extractBearerToken(headers);
  if (matchesOwnerToken(bearer, env)) {
    return { mode: "owner" };
  }

  if (
    await verifyCloudflareAccessJwt(headers.get("cf-access-jwt-assertion"), env)
  ) {
    return { mode: "owner" };
  }

  if (options.allowByok) {
    const byokKey = extractByokKey(headers);
    if (byokKey) {
      return { mode: "byok", byokApiKey: byokKey };
    }
  }

  if (
    options.allowPublicFreeTier &&
    String(env.AI_PUBLIC_FREE_TIER ?? "") === "true"
  ) {
    return { mode: "free-tier" };
  }

  const hasTokenConfigured = Boolean(
    env.AI_ACCESS_TOKEN || env.WORLD_WRITE_TOKEN,
  );
  if (String(env.AI_REQUIRE_AUTH ?? "") === "false" && !hasTokenConfigured) {
    return { mode: "open" };
  }

  return { mode: "denied" };
};
