import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogQueries, createCatalogPlaylist, findCatalogTracks, findPlaylistTracks, mixTrackSources } from "../lib/catalog-playlist.ts";

const rule = { version: 1, name: "90s country", source: "catalog", artists: [], genres: ["country"], releaseYears: { from: 1990, to: 1999 }, limit: 3 };
const track = (id, extra = {}) => ({ uri: `spotify:track:${id}`, artists: [{ name: "Example" }], album: { release_date: "1995-01-01" }, ...extra });
const page = (items, next = null) => Response.json({ tracks: { items, next } });

test("liked source filters the library directly for artist and year", async () => {
  const result = await findPlaylistTracks({ ...rule, source: "liked", genres: [], artists: ["Example"] }, async (path) => {
    assert.ok(path.startsWith("/me/tracks?"));
    return Response.json({ items: [track("a"), track("old", { album: { release_date: "1980" } }), track("other", { artists: [{ name: "Other" }] })].map((track) => ({ track })), next: null });
  });
  assert.deepEqual(result, ["spotify:track:a"]);
});
test("new source reads every library page and excludes liked and relinked tracks", async () => {
  const result = await findPlaylistTracks({ ...rule, source: "new" }, async (path) => {
    if (path.includes("/me/tracks")) return path.includes("offset=0")
      ? Response.json({ items: [{ track: track("a") }], next: "more" })
      : Response.json({ items: [{ track: track("b") }], next: null });
    return page([track("a"), track("b"), track("relinked", { linked_from: { uri: "spotify:track:a" } }), track("fresh")]);
  });
  assert.deepEqual(result, ["spotify:track:fresh"]);
});
test("liked genre results intersect search with library before applying limit", async () => {
  const result = await findPlaylistTracks({ ...rule, source: "liked", limit: 1 }, async (path) => path.startsWith("/me/tracks")
    ? Response.json({ items: [{ track: track("liked") }], next: null })
    : page([track("unliked"), track("liked")]));
  assert.deepEqual(result, ["spotify:track:liked"]);
});
test("mix targets half and fills shortages without duplicates", () => {
  assert.deepEqual(mixTrackSources(["l1", "l2", "l3"], ["n1", "n2", "n3"], 4), ["l1", "l2", "n1", "n2"]);
  assert.deepEqual(mixTrackSources(["l1"], ["n1", "n2", "n3", "n4"], 4), ["l1", "n1", "n2", "n3"]);
  assert.deepEqual(mixTrackSources(["l1", "l2", "l3"], [], 3), ["l1", "l2", "l3"]);
});
test("mixed source combines liked matches with new catalog matches", async () => {
  const result = await findPlaylistTracks({ ...rule, genres: [], source: "mixed", limit: 4 }, async (path) => path.startsWith("/me/tracks")
    ? Response.json({ items: [track("l1"), track("l2"), track("l3")].map((track) => ({ track })), next: null })
    : page([track("l1"), track("n1"), track("n2"), track("n3")]));
  assert.deepEqual(result, ["spotify:track:l1", "spotify:track:l2", "spotify:track:n1", "spotify:track:n2"]);
});
test("incomplete or failed library reads stop creation before writes", async () => {
  await assert.rejects(createCatalogPlaylist({ ...rule, source: "new" }, async (path, init) => {
    assert.equal(init, undefined);
    assert.ok(path.startsWith("/me/tracks"));
    return Response.json({ items: [], next: "more" });
  }), { code: "library_incomplete" });
});

test("combines OR lists as separate AND queries without raw model queries", () => {
  assert.deepEqual(catalogQueries({ ...rule, artists: ["A", "B"], genres: ["country", "rock"] }), [
    'artist:"A" genre:"country" year:1990-1999', 'artist:"A" genre:"rock" year:1990-1999',
    'artist:"B" genre:"country" year:1990-1999', 'artist:"B" genre:"rock" year:1990-1999',
  ]);
});
test("rejects attempts to escape a search field", () => {
  for (const artist of ['A" OR genre:rock', "artist:Other", "A\\B"]) assert.throws(() => catalogQueries({ ...rule, artists: [artist] }));
});
test("invalid rules never reach Spotify", async () => {
  await assert.rejects(createCatalogPlaylist({ ...rule, limit: 101 }, () => assert.fail("No API call")));
  await assert.rejects(createCatalogPlaylist({ ...rule, neverPlayed: true }, () => assert.fail("No API call")));
});
test("deduplicates and excludes wrong years, unavailable and local tracks", async () => {
  const result = await findCatalogTracks(rule, async () => page([
    track("a"), track("a"), track("old", { album: { release_date: "1989" } }),
    track("local", { is_local: true }), track("blocked", { is_playable: false }),
    null, track("b"), track("c"), track("d"),
  ]));
  assert.deepEqual(result, ["spotify:track:a", "spotify:track:b", "spotify:track:c"]);
});
test("exact artist matching excludes similarly named artists", async () => {
  assert.deepEqual(await findCatalogTracks({ ...rule, artists: ["EXAMPLE"] }, async () => page([track("yes"), track("no", { artists: [{ name: "Example Tribute" }] })])), ["spotify:track:yes"]);
});
test("paginates using local offsets, not provider-supplied URLs", async () => {
  const paths = [];
  const result = await findCatalogTracks(rule, async (path) => {
    paths.push(path);
    return paths.length === 1 ? page([track("a")], "https://untrusted.invalid") : page([track("b"), track("c")]);
  });
  assert.equal(result.length, 3);
  assert.equal(new URL(paths[1], "https://api.spotify.com").searchParams.get("offset"), "10");
  assert.ok(paths.every((path) => path.startsWith("/search?")));
});
test("bounds catalog search even when every result is duplicated", async () => {
  let calls = 0;
  await findCatalogTracks(rule, async () => { calls++; return page([track("a")], "more"); });
  assert.equal(calls, 50);
});
test("zero matches never creates an empty playlist", async () => {
  await assert.rejects(createCatalogPlaylist(rule, async (path) => { assert.ok(path.startsWith("/search?")); return page([]); }), { code: "no_matches" });
});
test("creates private playlist and adds only selected catalog URIs", async () => {
  const writes = [];
  const result = await createCatalogPlaylist(rule, async (path, init) => {
    if (!init) return page([track("a"), track("b")]);
    writes.push({ path, body: JSON.parse(init.body), method: init.method });
    return Response.json({ id: "abc123", snapshot_id: "snapshot" });
  });
  assert.equal(writes.length, 2);
  assert.equal(writes[0].path, "/me/playlists");
  assert.equal(writes[0].body.public, false);
  assert.equal(writes[0].body.name, rule.name);
  assert.deepEqual(writes[1].body, { uris: ["spotify:track:a", "spotify:track:b"] });
  assert.equal(result.playlistUrl, "https://open.spotify.com/playlist/abc123");
  assert.equal(result.trackCount, 2);
});
test("never retries an uncertain create request", async () => {
  let writes = 0;
  await assert.rejects(createCatalogPlaylist(rule, async (path, init) => {
    if (!init) return page([track("a")]);
    writes++; throw new Error("Lost response");
  }), { code: "creation_uncertain" });
  assert.equal(writes, 1);
});
test("failed item addition returns the existing playlist URL without recreating", async () => {
  let writes = 0;
  await assert.rejects(createCatalogPlaylist(rule, async (path, init) => {
    if (!init) return page([track("a")]);
    writes++;
    if (path === "/me/playlists") return Response.json({ id: "existing" });
    throw new Error("Lost response");
  }), { code: "playlist_incomplete", playlistUrl: "https://open.spotify.com/playlist/existing" });
  assert.equal(writes, 2);
});
test("search failure happens before writes", async () => {
  await assert.rejects(createCatalogPlaylist(rule, async (path, init) => { assert.equal(init, undefined); throw new Error("Rate limited"); }));
});
