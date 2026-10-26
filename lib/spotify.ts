import { env } from "cloudflare:workers";

export const SPOTIFY_SCOPES = [
  "user-library-read",
  "user-read-recently-played",
  "user-top-read",
  "playlist-read-private",
  "playlist-modify-private",
  "ugc-image-upload",
] as const;

type RuntimeValue = string | undefined;

const SPOTIFY_REQUEST_TIMEOUT_MS = 15_000;
const SPOTIFY_MAX_ATTEMPTS = 2;
const SPOTIFY_MAX_RETRY_DELAY_MS = 10_000;

export class SpotifyConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpotifyConfigurationError";
  }
}

export class SpotifyApiError extends Error {
  constructor(public readonly status: number, retryAfterMs?: number) {
    super(
      status === 429
        ? `Spotify rate limit reached${retryAfterMs ? `; retry after ${Math.ceil(retryAfterMs / 1000)} seconds` : ""}.`
        : `Spotify request failed (${status}).`,
    );
    this.name = "SpotifyApiError";
  }
}

export async function spotifyApiFetch(url: string, accessToken: string, init?: RequestInit) {
  for (let attempt = 0; attempt < SPOTIFY_MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), SPOTIFY_REQUEST_TIMEOUT_MS);
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${accessToken}`);

    try {
      const response = await fetch(url, { ...init, headers, signal: controller.signal });
      if (response.ok) return response;

      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < SPOTIFY_MAX_ATTEMPTS - 1) {
        await wait(response.status === 429 ? getRetryDelay(response, attempt) : 1_000);
        continue;
      }

      throw new SpotifyApiError(response.status, response.status === 429 ? getRetryDelay(response, attempt) : undefined);
    } catch (error) {
      if (error instanceof SpotifyApiError) throw error;
      if (attempt < SPOTIFY_MAX_ATTEMPTS - 1) {
        await wait(1_000);
        continue;
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new Error("Spotify request timed out. Try again later.");
      }
      throw error instanceof Error ? error : new Error("Spotify request failed.");
    } finally {
      clearTimeout(timeoutId);
    }
  }

  throw new Error("Spotify request failed.");
}

function getRetryDelay(response: Response, attempt: number) {
  const retryAfter = Number(response.headers.get("Retry-After"));
  if (Number.isFinite(retryAfter) && retryAfter >= 0) {
    return Math.min(Math.max(retryAfter * 1_000, 250), SPOTIFY_MAX_RETRY_DELAY_MS);
  }
  return Math.min(1_000 * 2 ** attempt, SPOTIFY_MAX_RETRY_DELAY_MS);
}

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

export function getSpotifyConfig(request: Request) {
  const clientId = getRuntimeValue("SPOTIFY_CLIENT_ID");
  const clientSecret = getRuntimeValue("SPOTIFY_CLIENT_SECRET");

  if (!clientId || !clientSecret) {
    throw new SpotifyConfigurationError(
      "Spotify is not configured yet. Add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET to the Site runtime environment.",
    );
  }

  return {
    clientId,
    clientSecret,
    redirectUri:
      getRuntimeValue("SPOTIFY_REDIRECT_URI") ??
      new URL("/api/spotify/callback", request.url).toString(),
  };
}

export function createSpotifyState() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return toBase64Url(bytes);
}

export function spotifyStateCookie(value: string, request: Request, maxAge = 600) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `spotify_oauth_state=${value}; HttpOnly; SameSite=Lax; Path=/api/spotify; Max-Age=${maxAge}${secure}`;
}

export async function encryptSpotifyToken(value: string) {
  const key = await getEncryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(value),
  );

  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(encrypted))}`;
}

export async function decryptSpotifyToken(value: string) {
  const [encodedIv, encodedCiphertext] = value.split(".");
  if (!encodedIv || !encodedCiphertext) {
    throw new Error("Stored Spotify token is invalid.");
  }

  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(encodedIv) },
    await getEncryptionKey(),
    fromBase64Url(encodedCiphertext),
  );

  return new TextDecoder().decode(decrypted);
}

export async function refreshSpotifyAccessToken(
  refreshToken: string,
  config: ReturnType<typeof getSpotifyConfig>,
) {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  const token = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!response.ok || !token.access_token || !token.expires_in) {
    throw new Error("Spotify could not refresh its connection. Reconnect Spotify and try again.");
  }

  return token;
}

function getRuntimeValue(name: string): RuntimeValue {
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" && value.trim() ? value : undefined;
}

async function getEncryptionKey() {
  const encoded = getRuntimeValue("TOKEN_ENCRYPTION_KEY");
  if (!encoded) {
    throw new SpotifyConfigurationError(
      "TOKEN_ENCRYPTION_KEY is missing. Set a base64-encoded 32-byte key in the Site runtime environment.",
    );
  }

  const raw = fromBase64Url(encoded);
  if (raw.byteLength !== 32) {
    throw new SpotifyConfigurationError(
      "TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes.",
    );
  }

  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function fromBase64Url(value: string) {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
