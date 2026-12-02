import { eq } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { getChatGPTUser } from "../../../chatgpt-auth";
import { getDb } from "../../../../db";
import { spotifyConnections } from "../../../../db/schema";
import { playlistRuleSchema } from "../../../../lib/playlist-rules";
import { CatalogPlaylistError, createCatalogPlaylist } from "../../../../lib/catalog-playlist";
import { getSpotifyAccessToken } from "../../../../lib/spotify-access-token";
import { SpotifyApiError } from "../../../../lib/spotify";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });

export async function POST(request: Request) {
  const user = await getChatGPTUser();
  if (!user) return json({ error: "Sign in to create a playlist.", code: "sign_in" }, 401);
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Create playlists from this website.", code: "invalid_origin" }, 403);
  const parsed = playlistRuleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Review your playlist rules before creating it.", code: "invalid_rules" }, 400);
  const runtime = env as unknown as Record<string, unknown>;
  if (["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "TOKEN_ENCRYPTION_KEY"].some((name) => typeof runtime[name] !== "string" || !runtime[name])) {
    return json({ error: "Spotify is not configured in this environment yet. Playlist creation needs the server’s Spotify credentials and token-encryption key.", code: "not_configured" }, 503);
  }
  try {
    const connection = await getDb().query.spotifyConnections.findFirst({ where: eq(spotifyConnections.userId, user.userId) });
    if (!connection || !connection.scopes.split(/\s+/).includes("playlist-modify-private")) return json({ error: "Connect Spotify to create a private playlist.", code: "connect_spotify" }, 409);
    if (parsed.data.source !== "catalog" && !connection.scopes.split(/\s+/).includes("user-library-read")) return json({ error: "Reconnect Spotify to allow checking your Liked Songs.", code: "connect_spotify" }, 409);
    let token: string;
    try { token = await getSpotifyAccessToken(connection, request); }
    catch { return json({ error: "Reconnect Spotify to refresh your connection.", code: "connect_spotify" }, 409); }
    const result = await createCatalogPlaylist(parsed.data, async (path, init) => {
      // No retry: POST /me/playlists has no idempotency key and can succeed even if its response is lost.
      const response = await fetch(`https://api.spotify.com/v1${path}`, {
        ...init, headers: { ...init?.headers, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new SpotifyApiError(response.status);
      return response;
    });
    return json(result);
  } catch (error) {
    if (error instanceof CatalogPlaylistError) return json({ error: error.message, code: error.code, playlistUrl: error.playlistUrl }, error.code === "no_matches" || error.code === "invalid_filter" ? 422 : 502);
    if (error instanceof SpotifyApiError && (error.status === 401 || error.status === 403)) return json({ error: "Reconnect Spotify and check that this account has access to the app.", code: "connect_spotify" }, 409);
    return json({ error: "Spotify catalog search is temporarily unavailable. No playlist was created. Try again later.", code: "search_failed" }, 503);
  }
}
