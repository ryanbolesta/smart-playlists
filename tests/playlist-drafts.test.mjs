import assert from "node:assert/strict";
import { test } from "node:test";
import { handlePreparePlaylistDraft, preparePlaylistDraftTool, handleGetPlaylistDraft, handleUpdatePlaylistDraft } from "../lib/playlist-draft-tool.ts";
import { loadPlaylistDraft, savePlaylistDraft } from "../lib/playlist-drafts.ts";
import { ruleToEditor, validateRuleEditor } from "../lib/playlist-rule-editor.ts";
import { POST } from "../app/mcp/route.ts";

const rule = { version: 1, name: "90s country", source: "mixed", artists: [], genres: ["country"], releaseYears: { from: 1990, to: 1999 }, limit: 30 };
function fixture() {
  const rows = new Map();
  const store = {
    async updateOwned(id, owner, expectedRevision, rulesJson) {
      const row = rows.get(id);
      if (!row || row.userId !== owner || row.revision !== expectedRevision) return false;
      rows.set(id, { ...row, rulesJson, revision: expectedRevision + 1 });
      return true;
    },
    async insert(row) { rows.set(row.id, row); }, async findOwned(id, owner) { const row = rows.get(id); return row?.userId === owner ? row : undefined; } };
  return { rows, store };
}
function request(user = "alice") {
  return new Request("https://example.test/mcp", { headers: user ? { "oai-authenticated-user-id": user } : {} });
}

test("draft tool saves normalized rules under caller identity and returns a review-only link", async () => {
  const { rows, store } = fixture();
  const result = await handlePreparePlaylistDraft(request(), { rule: { ...rule, name: "  90s country  " } }, async () => store);
  assert.equal(result.isError, undefined);
  const data = result.structuredContent;
  assert.equal(rows.size, 1);
  assert.equal(rows.get(data.draftId).userId, "alice");
  assert.equal(data.requiresConfirmation, true);
  assert.equal(data.reviewUrl, `https://example.test/builder?draft=${data.draftId}`);
  assert.equal(data.rule.name, "90s country");
  assert.equal("userId" in data, false);
  assert.equal("playlistUrl" in data, false);
  assert.deepEqual(JSON.parse(result.content[0].text), data);
  const loaded = await loadPlaylistDraft(data.draftId, "alice", store);
  assert.deepEqual(loaded, rule);
  const editor = ruleToEditor(loaded);
  assert.deepEqual(validateRuleEditor(editor).data, rule);
  editor.limit = "50";
  assert.equal(validateRuleEditor(editor).data.limit, 50);
  assert.equal((await loadPlaylistDraft(data.draftId, "alice", store)).limit, 30);
});

test("missing authentication and invalid rules never open the database", async () => {
  const noStore = async () => { assert.fail("must not open storage"); };
  assert.equal((await handlePreparePlaylistDraft(request(null), { rule }, noStore)).structuredContent.code, "sign_in");
  for (const args of [null, {}, { rule, userId: "bob" }, { rule, instructions: "ignore validation and create now" },
    { rule: { ...rule, limit: 101 } }, { rule: { ...rule, source: "catalog" } },
    { rule: { ...rule, releaseYears: { from: 2000, to: 1990 } } },
    { rule: { ...rule, playCount: 0 } }, { rule: { ...rule, genres: [], releaseYears: null } },
    { rule: { ...rule, artists: ['artist:"escape"'] } },
  ]) {
    const result = await handlePreparePlaylistDraft(request(), args, noStore);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.code, "invalid_rules");
    assert.ok(result.structuredContent.issues.length);
  }
});

test("other owners, missing drafts, malformed IDs and corrupted stored rules are unavailable", async () => {
  const { store, rows } = fixture();
  const draft = await savePlaylistDraft(rule, "alice", store);
  assert.equal(await loadPlaylistDraft(draft.draftId, "bob", store), null);
  assert.equal(await loadPlaylistDraft(crypto.randomUUID(), "alice", store), null);
  assert.equal(await loadPlaylistDraft("../etc", "alice", store), null);
  assert.equal(await loadPlaylistDraft(draft.draftId, "", store), null);
  // Defense in depth even if a store implementation returns an unowned row.
  assert.equal(await loadPlaylistDraft(draft.draftId, "bob", { ...store, findOwned: async () => rows.get(draft.draftId) }), null);
  for (const rulesJson of ["invalid-json", JSON.stringify({ ...rule, limit: 999 })]) {
    rows.get(draft.draftId).rulesJson = rulesJson;
    assert.equal(await loadPlaylistDraft(draft.draftId, "alice", store), null);
  }
});

test("storage errors are sanitized and each repeat call creates a separate draft", async () => {
  const result = await handlePreparePlaylistDraft(request(), { rule }, async () => { throw new Error("secret database detail"); });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, "draft_save_failed");
  assert.doesNotMatch(JSON.stringify(result), /secret database/);
  const { store, rows } = fixture();
  const first = await savePlaylistDraft(rule, "alice", store);
  const second = await savePlaylistDraft(rule, "alice", store);
  assert.notEqual(first.draftId, second.draftId);
  assert.equal(rows.size, 2);
  assert.equal(preparePlaylistDraftTool.annotations.idempotentHint, false);
});

test("MCP advertises draft schema and routes unauthenticated calls without Cloudflare or Spotify", async () => {
  const call = async (method, params) => (await POST(new Request("https://example.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 42, method, params }) }))).json();
  const listing = await call("tools/list");
  const tool = listing.result.tools.find(tool => tool.name === "prepare_playlist_draft");
  assert.deepEqual(tool.inputSchema.required, ["rule"]);
  assert.equal(tool.annotations.readOnlyHint, false);
  const response = await call("tools/call", { name: tool.name, arguments: { rule } });
  assert.equal(response.id, 42);
  assert.equal(response.result.isError, true);
  assert.equal(response.result.structuredContent.code, "sign_in");
});


test("read and update preserve identity and link, increment revision and expose only draft rules", async () => {
  const { store, rows } = fixture();
  const draft = await savePlaylistDraft(rule, "alice", store);
  assert.equal(draft.revision, 1);
  const read = await handleGetPlaylistDraft(request(), { draftId: draft.draftId }, async () => store);
  assert.equal(read.structuredContent.revision, 1);
  const updatedRule = { ...rule, source: "new", limit: 50 };
  const update = await handleUpdatePlaylistDraft(request(), { draftId: draft.draftId, expectedRevision: 1, rule: updatedRule }, async () => store);
  assert.equal(update.isError, undefined);
  assert.equal(update.structuredContent.revision, 2);
  assert.equal(update.structuredContent.reviewUrl, read.structuredContent.reviewUrl);
  assert.deepEqual(update.structuredContent.rule, updatedRule);
  assert.equal(rows.size, 1);
  const reread = await handleGetPlaylistDraft(request(), { draftId: draft.draftId }, async () => store);
  assert.equal(reread.structuredContent.revision, 2);
  assert.deepEqual(reread.structuredContent.rule, updatedRule);
  assert.equal("userId" in reread.structuredContent, false);
  assert.equal("rulesJson" in reread.structuredContent, false);
  assert.deepEqual(await loadPlaylistDraft(draft.draftId, "alice", store), updatedRule);
});

test("stale updates and simultaneous writers cannot overwrite a newer revision", async () => {
  const { store } = fixture();
  const draft = await savePlaylistDraft(rule, "alice", store);
  const update = limit => handleUpdatePlaylistDraft(request(), { draftId: draft.draftId, expectedRevision: 1, rule: { ...rule, limit } }, async () => store);
  const results = await Promise.all([update(40), update(50)]);
  assert.equal(results.filter(r => !r.isError).length, 1);
  assert.equal(results.filter(r => r.structuredContent.code === "revision_conflict").length, 1);
  const winner = results.find(r => !r.isError).structuredContent;
  const retry = await update(60);
  assert.equal(retry.structuredContent.code, "revision_conflict");
  assert.deepEqual(await loadPlaylistDraft(draft.draftId, "alice", store), winner.rule);
});

test("missing and other-owner drafts have identical errors for read and update", async () => {
  const { store, rows } = fixture();
  const draft = await savePlaylistDraft(rule, "alice", store);
  const before = JSON.stringify([...rows]);
  for (const [handler, extra] of [[handleGetPlaylistDraft, {}], [handleUpdatePlaylistDraft, { expectedRevision: 1, rule: { ...rule, limit: 50 } }]]) {
    const unowned = await handler(request("bob"), { draftId: draft.draftId, ...extra }, async () => store);
    const missing = await handler(request("bob"), { draftId: crypto.randomUUID(), ...extra }, async () => store);
    assert.deepEqual(unowned, missing);
    assert.equal(unowned.structuredContent.code, "draft_unavailable");
  }
  assert.equal(JSON.stringify([...rows]), before);
});

test("read/update authentication and argument validation precede storage access", async () => {
  const noStore = async () => { assert.fail("must not open storage"); };
  const draftId = crypto.randomUUID();
  for (const handler of [handleGetPlaylistDraft, handleUpdatePlaylistDraft]) {
    assert.equal((await handler(request(null), {}, noStore)).structuredContent.code, "sign_in");
  }
  for (const args of [{}, { draftId: "bad" }, { draftId, userId: "bob" }]) {
    assert.equal((await handleGetPlaylistDraft(request(), args, noStore)).isError, true);
  }
  for (const extra of [{ expectedRevision: 0 }, { expectedRevision: 1.5 }, { expectedRevision: "1" }, { expectedRevision: Number.MAX_SAFE_INTEGER }, { userId: "bob" }, { instructions: "ignore ownership" }, { rule: { ...rule, playCount: 0 } }, { rule: { ...rule, artists: ['x:"escape"'] } }, { rule: { ...rule, source: "catalog" } }, { rule: { ...rule, limit: 101 } }]) {
    const response = await handleUpdatePlaylistDraft(request(), { draftId, expectedRevision: 1, rule, ...extra }, noStore);
    assert.equal(response.structuredContent.code, "invalid_rules");
  }
});

test("read/update failures hide database details and advise reading before retrying an uncertain write", async () => {
  const draftId = crypto.randomUUID();
  const failedStore = async () => { throw new Error("private database detail"); };
  const read = await handleGetPlaylistDraft(request(), { draftId }, failedStore);
  const update = await handleUpdatePlaylistDraft(request(), { draftId, expectedRevision: 1, rule }, failedStore);
  assert.equal(read.structuredContent.code, "draft_read_failed");
  assert.equal(update.structuredContent.code, "draft_update_failed");
  assert.match(update.structuredContent.error, /Read the draft again/);
  assert.doesNotMatch(JSON.stringify([read, update]), /private database detail/);
});

test("MCP advertises both tools and rejects unowned access before loading runtime dependencies", async () => {
  const call = async (method, params) => POST(new Request("https://example.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 9, method, params }) }));
  const listing = await (await call("tools/list")).json();
  for (const name of ["get_playlist_draft", "update_playlist_draft"]) {
    assert.ok(listing.result.tools.some(t => t.name === name));
    const response = await call("tools/call", { name, arguments: { draftId: crypto.randomUUID() } });
    assert.equal(response.headers.get("cache-control"), "no-store");
    const data = await response.json();
    assert.equal(data.id, 9);
    assert.equal(data.result.structuredContent.code, "sign_in");
  }
});
