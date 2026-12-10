import { z } from "zod";
import { playlistRuleSchema, type PlaylistRule } from "./playlist-rules.ts";

export const preparePlaylistDraftSchema = z.object({ rule: playlistRuleSchema }).strict().superRefine(({ rule }, ctx) => {
  if (rule.source === "catalog") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rule", "source"], message: "Choose liked, new, or mixed for a new draft." });
  for (const field of ["artists", "genres"] as const) {
    rule[field].forEach((value, index) => {
      if (/["\\:\u0000-\u001f]/u.test(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rule", field, index], message: "Names cannot contain quotes, backslashes, colons, or control characters." });
    });
  }
});

export type PlaylistDraftRow = { id: string; userId: string; rulesJson: string; createdAt: string };
export type PlaylistDraftStore = {
  insert: (draft: PlaylistDraftRow) => Promise<void>;
  findOwned: (id: string, userId: string) => Promise<PlaylistDraftRow | undefined>;
};

export function draftReviewPath(id: string) { return `/builder?draft=${encodeURIComponent(id)}`; }

export async function savePlaylistDraft(rule: PlaylistRule, userId: string, store: PlaylistDraftStore) {
  if (!userId.trim()) throw new Error("Authentication required.");
  const validated = preparePlaylistDraftSchema.parse({ rule }).rule;
  const id = crypto.randomUUID();
  await store.insert({ id, userId, rulesJson: JSON.stringify(validated), createdAt: new Date().toISOString() });
  return { draftId: id, rule: validated, reviewPath: draftReviewPath(id) };
}

export async function loadPlaylistDraft(id: string, userId: string, store: PlaylistDraftStore): Promise<PlaylistRule | null> {
  if (!userId.trim() || !z.string().uuid().safeParse(id).success) return null;
  const row = await store.findOwned(id, userId);
  if (!row || row.userId !== userId || row.id !== id) return null;
  try {
    const parsed = preparePlaylistDraftSchema.safeParse({ rule: JSON.parse(row.rulesJson) });
    return parsed.success ? parsed.data.rule : null;
  } catch { return null; }
}
