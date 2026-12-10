import { MAX_PLAYLIST_FILTER_VALUES, MAX_PLAYLIST_LIMIT, MIN_RELEASE_YEAR, MAX_RELEASE_YEAR } from "./playlist-rules.ts";
import { preparePlaylistDraftSchema, savePlaylistDraft, type PlaylistDraftStore } from "./playlist-drafts.ts";

const nameSchema = { type: "string", minLength: 1, maxLength: 100 };
const yearSchema = { type: "integer", minimum: MIN_RELEASE_YEAR, maximum: MAX_RELEASE_YEAR };
export const preparePlaylistDraftTool = {
  name: "prepare_playlist_draft",
  description: "Save validated playlist rules for the authenticated caller and return a website review link. Ask about ambiguous requests first. Never creates a Spotify playlist or accesses Spotify content. Each call creates a new draft; the user must review and explicitly confirm creation on the website.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    type: "object", additionalProperties: false, required: ["rule"],
    properties: { rule: {
      type: "object", additionalProperties: false,
      required: ["version", "name", "source", "artists", "genres", "releaseYears", "limit"],
      properties: {
        version: { type: "integer", enum: [1] }, name: nameSchema,
        source: { type: "string", enum: ["liked", "new", "mixed"] },
        artists: { type: "array", items: nameSchema, maxItems: MAX_PLAYLIST_FILTER_VALUES },
        genres: { type: "array", items: nameSchema, maxItems: MAX_PLAYLIST_FILTER_VALUES },
        releaseYears: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: yearSchema, to: yearSchema } }] },
        limit: { type: "integer", minimum: 1, maximum: MAX_PLAYLIST_LIMIT },
      },
    } },
  },
};

function result(data: Record<string, unknown>, isError = false) {
  return { structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }], ...(isError ? { isError: true } : {}) };
}

/** Dependency injection keeps auth/validation tests independent of Cloudflare. */
export async function handlePreparePlaylistDraft(request: Request, args: unknown, getStore: () => Promise<PlaylistDraftStore>) {
  // Sites authenticates and supplies this header. Never accept an owner in arguments.
  const userId = request.headers.get("oai-authenticated-user-id");
  if (!userId?.trim()) return result({ code: "sign_in", error: "Connect Smart Playlists with your account before saving a draft." }, true);
  const parsed = preparePlaylistDraftSchema.safeParse(args);
  if (!parsed.success) return result({ code: "invalid_rules", error: "Correct these rules before preparing a draft.", issues: parsed.error.issues.map(issue => ({ path: issue.path.join("."), message: issue.message })) }, true);
  try {
    const draft = await savePlaylistDraft(parsed.data.rule, userId, await getStore());
    return result({ draftId: draft.draftId, rule: draft.rule, reviewUrl: new URL(draft.reviewPath, request.url).toString(), requiresConfirmation: true, message: "Draft saved. Open the review link, edit the rules if needed, and confirm creation. No Spotify playlist has been created." });
  } catch {
    return result({ code: "draft_save_failed", error: "Could not confirm that the draft was saved. No Spotify playlist was created. Retrying may save another draft." }, true);
  }
}
