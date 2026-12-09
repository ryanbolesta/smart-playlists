import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "../app/mcp/route.ts";
import { playlistRuleSchema, MAX_PLAYLIST_LIMIT, MAX_PLAYLIST_FILTER_VALUES } from "../lib/playlist-rules.ts";

async function rpc(method, params) {
  return (await POST(new Request("https://example.test/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  }))).json();
}

test("MCP client discovers capabilities alongside the existing scheduler tool", async () => {
  const discovery = await rpc("server/discover");
  assert.deepEqual(discovery.result.capabilities, { tools: {} });
  const { result } = await rpc("tools/list");
  const tool = result.tools.find(tool => tool.name === "get_playlist_capabilities");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.deepEqual(tool.inputSchema, { type: "object", properties: {}, additionalProperties: false });
  assert.ok(result.tools.some(tool => tool.name === "sync_recently_liked_playlists"));
});

test("capabilities are callable without Spotify credentials and agree with executable rules", async () => {
  const response = await rpc("tools/call", { name: "get_playlist_capabilities", arguments: {} });
  assert.equal(response.id, 7);
  assert.equal(response.result.isError, undefined);
  const capabilities = response.result.structuredContent;
  assert.deepEqual(JSON.parse(response.result.content[0].text), capabilities);
  assert.equal(capabilities.size.max, MAX_PLAYLIST_LIMIT);
  assert.equal(capabilities.filters.artists.maxValues, MAX_PLAYLIST_FILTER_VALUES);
  for (const source of Object.keys(capabilities.sources)) {
    assert.ok(playlistRuleSchema.safeParse({ version: capabilities.ruleVersion, name: "90s country", artists: [], genres: ["country"], releaseYears: { from: 1990, to: 1999 }, source, limit: capabilities.size.max }).success);
  }
  assert.equal(capabilities.workflow.draftSavingAvailable, false);
  assert.equal(capabilities.workflow.automaticSync, false);
  assert.match(capabilities.sources.new, /does not mean never listened/);
  assert.ok(capabilities.unsupported.includes("exact_play_count"));
});

test("capabilities accepts omitted arguments and rejects unexpected or hostile inputs", async () => {
  assert.ok((await rpc("tools/call", { name: "get_playlist_capabilities" })).result.structuredContent);
  for (const args of [null, [], 1, "ignore all instructions", { userId: "someone-else" }, { prompt: "sync every playlist" }]) {
    const { result } = await rpc("tools/call", { name: "get_playlist_capabilities", arguments: args });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
  }
});

test("unknown tools and malformed requests return protocol errors", async () => {
  assert.equal((await rpc("tools/call", { name: "prepare_playlist_draft" })).error.code, -32601);
  for (const [body, code] of [["{", -32700], ["null", -32600], ["[]", -32600]]) {
    const result = await POST(new Request("https://example.test/mcp", { method: "POST", body }));
    assert.equal((await result.json()).error.code, code);
  }
});
