import { getPlaylistCapabilities, playlistCapabilitiesTool } from "../../lib/playlist-capabilities.ts";
import { handlePreparePlaylistDraft, preparePlaylistDraftTool, handleGetPlaylistDraft, getPlaylistDraftTool, handleUpdatePlaylistDraft, updatePlaylistDraftTool } from "../../lib/playlist-draft-tool.ts";

export const dynamic = "force-dynamic";
const tools = [playlistCapabilitiesTool, preparePlaylistDraftTool, getPlaylistDraftTool, updatePlaylistDraftTool, { name: "sync_recently_liked_playlists", description: "Synchronize every existing managed playlist configured in Smart Playlists.", inputSchema: { type: "object", properties: {}, additionalProperties: false } }];

export async function POST(request: Request) {
  let rpc: { id?: string | number | null; method?: string; params?: { name?: string; arguments?: unknown } };
  try { rpc = await request.json(); } catch { return Response.json(jsonRpcError(null, -32700, "Invalid JSON."), { status: 400 }); }
  if (!rpc || typeof rpc !== "object" || Array.isArray(rpc)) return Response.json(jsonRpcError(null, -32600, "Invalid request."), { status: 400 });
  const id = rpc.id ?? null;
  if (rpc.method === "server/discover") return Response.json(jsonRpcResult(id, { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }));
  if (rpc.method === "tools/list") return Response.json(jsonRpcResult(id, { tools }));
  if (rpc.method === "tools/call") {
    const draftHandlers = new Map([
      [preparePlaylistDraftTool.name, handlePreparePlaylistDraft],
      [getPlaylistDraftTool.name, handleGetPlaylistDraft],
      [updatePlaylistDraftTool.name, handleUpdatePlaylistDraft],
    ]);
    const draftHandler = typeof rpc.params?.name === "string" ? draftHandlers.get(rpc.params.name) : undefined;
    if (draftHandler) {
      const result = await draftHandler(request, rpc.params?.arguments, async () => {
        const { getPlaylistDraftStore } = await import("../../lib/playlist-draft-store");
        return getPlaylistDraftStore();
      });
      return Response.json(jsonRpcResult(id, result), { headers: { "Cache-Control": "no-store" } });
    }
    if (rpc.params?.name === playlistCapabilitiesTool.name) {
      const args = rpc.params.arguments;
      if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length > 0)) {
        return Response.json(jsonRpcResult(id, { isError: true, content: [{ type: "text", text: "get_playlist_capabilities accepts only an empty arguments object." }] }));
      }
      const capabilities = getPlaylistCapabilities();
      return Response.json(jsonRpcResult(id, { structuredContent: capabilities, content: [{ type: "text", text: JSON.stringify(capabilities) }] }));
    }
    if (rpc.params?.name !== "sync_recently_liked_playlists" && rpc.params?.name !== "sync_managed_playlists") return Response.json(jsonRpcError(id, -32601, "Unknown tool."), { status: 404 });
    try {
      const { syncScheduledRecentlyLiked } = await import("../../lib/recently-liked-sync");
      const { syncScheduledLostAndFound } = await import("../../lib/lost-and-found-sync");
      const recentlyLiked = await syncScheduledRecentlyLiked(request);
      const lostAndFound = await syncScheduledLostAndFound(request);
      const failed = recentlyLiked.failed + lostAndFound.failed;
      const alerted = recentlyLiked.alerted + lostAndFound.alerted;
      const suppressed = failed - alerted;
      const persistentDetails = [...recentlyLiked.alerts, ...lostAndFound.alerts].join(" | ");
      const text = `Managed playlist sync complete: Recently Liked ${recentlyLiked.synced} synced, Lost & Found ${lostAndFound.synced} synced, ${suppressed} transient failure${suppressed === 1 ? "" : "s"} suppressed, ${alerted} persistent failure${alerted === 1 ? "" : "s"} requiring attention.${persistentDetails ? ` ${persistentDetails}` : ""}`;
      return Response.json(jsonRpcResult(id, { content: [{ type: "text", text }], ...(alerted > 0 ? { isError: true } : {}) }));
    } catch (error) {
      return Response.json(jsonRpcResult(id, { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not run the scheduled sync." }], isError: true }));
    }
  }
  return Response.json(jsonRpcError(id, -32601, "Method not found."), { status: 404 });
}
function jsonRpcResult(id: string | number | null, result: unknown) { return { jsonrpc: "2.0", id, result }; }
function jsonRpcError(id: string | number | null, code: number, message: string) { return { jsonrpc: "2.0", id, error: { code, message } }; }
