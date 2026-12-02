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
  linked_from: z.object({ uri: z.string() }).optional(),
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

/** Bounded round-robin search. Filtering happens before the limit is applied. */
export async function findCatalogTracks(input: unknown, request: SpotifyRequest, accept: (track: z.infer<typeof trackSchema>) => boolean = () => true) {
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
        if (!accept(track)) continue;
        uris.add(track.uri);
        if (uris.size >= rule.limit) break;
      }
    }
  }
  return [...uris];
}

/** Read the complete library or fail closed: a partial library cannot safely exclude liked songs. */
async function readLikedTracks(request: SpotifyRequest) {
  const tracks: z.infer<typeof trackSchema>[] = [];
  const liked = new Set<string>();
  const deadline = Date.now() + 45_000;
  for (let offset = 0; offset < 50_000; offset += 50) {
    if (Date.now() >= deadline) break;
    const response = await request(`/me/tracks?limit=50&offset=${offset}`);
    const page = z.object({ items: z.array(z.object({ track: z.unknown() })), next: z.string().nullable() }).parse(await response.json());
    for (const item of page.items) {
      // Keep identity even when a saved track lacks metadata needed for matching.
      const identity = z.object({ uri: z.string(), linked_from: z.object({ uri: z.string() }).optional() }).safeParse(item.track);
      if (identity.success) {
        liked.add(identity.data.uri);
        if (identity.data.linked_from) liked.add(identity.data.linked_from.uri);
      }
      const parsed = trackSchema.safeParse(item.track);
      if (parsed.success) tracks.push(parsed.data);
    }
    if (page.next === null) return { tracks, liked };
    if (page.items.length === 0) break;
  }
  throw new CatalogPlaylistError("library_incomplete", "Your full Liked Songs library could not be checked in time. No playlist was created. Please try again later.");
}

export function mixTrackSources(liked: string[], fresh: string[], limit: number) {
  const selected = [...liked.slice(0, Math.ceil(limit / 2)), ...fresh.slice(0, Math.floor(limit / 2))];
  return [...new Set([...selected, ...liked, ...fresh])].slice(0, limit);
}

export async function findPlaylistTracks(input: unknown, request: SpotifyRequest) {
  const rule = playlistRuleSchema.parse(input);
  if (rule.source === "catalog") return findCatalogTracks(rule, request);
  const library = await readLikedTracks(request);
  const isLiked = (track: z.infer<typeof trackSchema>) => library.liked.has(track.uri) || !!(track.linked_from && library.liked.has(track.linked_from.uri));
  let liked: string[] = [];
  if (rule.source !== "new") {
    if (rule.genres.length) {
      // Spotify does not expose track genres. Use its genre search classification,
      // intersecting candidates with library identities before applying the limit.
      liked = await findCatalogTracks(rule, request, isLiked);
    } else {
      liked = [...new Set(library.tracks.filter((track) => {
        if (track.is_local || track.is_playable === false || track.restrictions?.reason) return false;
        if (rule.artists.length && !track.artists.some((artist) => rule.artists.some((name) => name.toLowerCase() === artist.name.toLowerCase()))) return false;
        const year = Number(track.album.release_date.slice(0, 4));
        return !rule.releaseYears || (Number.isInteger(year) && year >= rule.releaseYears.from && year <= rule.releaseYears.to);
      }).map((track) => track.uri))].slice(0, rule.limit);
    }
  }
  if (rule.source === "liked") return liked;
  const fresh = await findCatalogTracks(rule, request, (track) => !isLiked(track));
  return rule.source === "new" ? fresh : mixTrackSources(liked, fresh, rule.limit);
}

export async function createCatalogPlaylist(input: unknown, request: SpotifyRequest) {
  const rule = playlistRuleSchema.parse(input);
  const uris = await findPlaylistTracks(rule, request);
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
