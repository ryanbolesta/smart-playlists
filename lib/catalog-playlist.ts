import { z } from "zod";
import { playlistRuleSchema } from "./playlist-rules.ts";

type SpotifyRequest = (path: string, init?: RequestInit) => Promise<Response>;
const trackSchema = z.object({
  uri: z.string().regex(/^spotify:track:[a-zA-Z0-9]+$/),
  artists: z.array(z.object({ name: z.string() })),
  album: z.object({ release_date: z.string() }),
  is_local: z.boolean().optional(),
  is_playable: z.boolean().optional(),
  restrictions: z.object({ reason: z.string().optional() }).optional(),
});

export class CatalogPlaylistError extends Error {
  code: string;
  playlistUrl?: string;
  constructor(code: string, message: string, playlistUrl?: string) {
    super(message);
    this.code = code;
    this.playlistUrl = playlistUrl;
  }
}

// Quoted values cannot supply Spotify query operators or escape the field.
function quote(value: string) {
  if (/["\\:\u0000-\u001f]/u.test(value)) {
    throw new CatalogPlaylistError("invalid_filter", "Artist and genre names cannot contain quotes, backslashes, colons, or control characters.");
  }
  return `"${value}"`;
}

export function catalogQueries(input: unknown) {
  const rule = playlistRuleSchema.parse(input);
  const artists = rule.artists.length ? [...new Set(rule.artists)] : [null];
  const genres = rule.genres.length ? [...new Set(rule.genres)] : [null];
  return artists.flatMap((artist) => genres.map((genre) => [
    artist === null ? null : `artist:${quote(artist)}`,
    genre === null ? null : `genre:${quote(genre)}`,
    rule.releaseYears ? `year:${rule.releaseYears.from}-${rule.releaseYears.to}` : null,
  ].filter(Boolean).join(" ")));
}

/** Bounded round-robin search. No model, library, history, or sync dependencies. */
export async function findCatalogTracks(input: unknown, request: SpotifyRequest) {
  const rule = playlistRuleSchema.parse(input);
  const searches = catalogQueries(rule).map((q) => ({ q, offset: 0, done: false }));
  const uris = new Set<string>();
  const deadline = Date.now() + 30_000;
  let calls = 0;
  while (uris.size < rule.limit && searches.some((search) => !search.done) && calls < 50) {
    for (const search of searches) {
      if (search.done || calls >= 50 || uris.size >= rule.limit) continue;
      if (Date.now() >= deadline) throw new CatalogPlaylistError("search_timeout", "Catalog search took too long. Try fewer artist or genre filters. No playlist was created.");
      const params = new URLSearchParams({ q: search.q, type: "track", limit: "10", offset: String(search.offset) });
      const response = await request(`/search?${params}`);
      const page = z.object({ tracks: z.object({ items: z.array(z.unknown()), next: z.string().nullable() }) }).parse(await response.json());
      calls++;
      search.offset += 10;
      search.done = page.tracks.next === null || page.tracks.items.length === 0;
      for (const item of page.tracks.items) {
        const parsed = trackSchema.safeParse(item);
        if (!parsed.success) continue;
        const track = parsed.data;
        if (track.is_local || track.is_playable === false || track.restrictions?.reason) continue;
        if (rule.artists.length && !track.artists.some((artist) => rule.artists.some((name) => name.toLocaleLowerCase() === artist.name.toLocaleLowerCase()))) continue;
        const year = Number(track.album.release_date.slice(0, 4));
        if (rule.releaseYears && (!Number.isInteger(year) || year < rule.releaseYears.from || year > rule.releaseYears.to)) continue;
        uris.add(track.uri);
        if (uris.size >= rule.limit) break;
      }
    }
  }
  return [...uris];
}

export async function createCatalogPlaylist(input: unknown, request: SpotifyRequest) {
  const rule = playlistRuleSchema.parse(input);
  const uris = await findCatalogTracks(rule, request);
  if (!uris.length) throw new CatalogPlaylistError("no_matches", "No matching tracks were found. Try broader artists, genres, or years. No playlist was created.");
  let id: string;
  try {
    const response = await request("/me/playlists", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: rule.name, public: false, description: "Created with Smart Playlists. A one-time catalog selection; not automatically synchronized." }),
    });
    id = z.object({ id: z.string().regex(/^[a-zA-Z0-9]+$/) }).parse(await response.json()).id;
  } catch {
    throw new CatalogPlaylistError("creation_uncertain", "Spotify did not confirm creation. Check your Spotify library before trying again; a playlist may already exist.");
  }
  const playlistUrl = `https://open.spotify.com/playlist/${id}`;
  try {
    // One batch (the rule limit is at most 100). Never retry this POST automatically.
    const response = await request(`/playlists/${id}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uris }) });
    z.object({ snapshot_id: z.string().min(1) }).parse(await response.json());
  } catch {
    throw new CatalogPlaylistError("playlist_incomplete", "Your playlist was created, but adding tracks was not confirmed. Open it in Spotify to check its contents before creating another.", playlistUrl);
  }
  return { playlistUrl, trackCount: uris.length, requestedCount: rule.limit };
}
