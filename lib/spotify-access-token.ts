import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { spotifyConnections } from "../db/schema";
import { decryptSpotifyToken, encryptSpotifyToken, getSpotifyConfig, refreshSpotifyAccessToken } from "./spotify";

export async function getSpotifyAccessToken(connection: typeof spotifyConnections.$inferSelect, request: Request) {
  const expiresAt = Date.parse(connection.tokenExpiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > Date.now() + 60_000) return decryptSpotifyToken(connection.accessTokenCiphertext);
  const refreshToken = await decryptSpotifyToken(connection.refreshTokenCiphertext);
  const refreshed = await refreshSpotifyAccessToken(refreshToken, getSpotifyConfig(request));
  await getDb().update(spotifyConnections).set({
    accessTokenCiphertext: await encryptSpotifyToken(refreshed.access_token!),
    refreshTokenCiphertext: await encryptSpotifyToken(refreshed.refresh_token ?? refreshToken),
    tokenExpiresAt: new Date(Date.now() + refreshed.expires_in! * 1000).toISOString(),
    updatedAt: new Date().toISOString(),
  }).where(eq(spotifyConnections.userId, connection.userId));
  return refreshed.access_token!;
}
