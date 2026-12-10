import { z } from "zod";
import { playlistRuleSchema, type PlaylistRule } from "./playlist-rules.ts";

const draftRuleSchema = playlistRuleSchema.superRefine((rule, ctx) => {
  if (rule.source === "catalog") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["source"], message: "Choose liked, new, or mixed for a draft." });
  for (const field of ["artists", "genres"] as const) {
    rule[field].forEach((value, index) => {
      if (/["\\:\u0000-\u001f]/u.test(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field, index], message: "Names cannot contain quotes, backslashes, colons, or control characters." });
    });
  }
});

export const preparePlaylistDraftSchema = z.object({ rule: draftRuleSchema }).strict();
export const getPlaylistDraftSchema = z.object({ draftId: z.string().uuid() }).strict();
export const updatePlaylistDraftSchema = z.object({
  draftId: z.string().uuid(),
  expectedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1),
  rule: draftRuleSchema,
}).strict();

export type PlaylistDraftRow = { id: string; userId: string; rulesJson: string; createdAt: string; revision: number };
export type PlaylistDraftStore = {
  insert: (draft: PlaylistDraftRow) => Promise<void>;
  findOwned: (id: string, userId: string) => Promise<PlaylistDraftRow | undefined>;
  updateOwned: (id: string, userId: string, expectedRevision: number, rulesJson: string) => Promise<boolean>;
};

export function draftReviewPath(id: string) { return `/builder?draft=${encodeURIComponent(id)}`; }

export async function savePlaylistDraft(rule: PlaylistRule, userId: string, store: PlaylistDraftStore) {
  if (!userId.trim()) throw new Error("Authentication required.");
  const validated = preparePlaylistDraftSchema.parse({ rule }).rule;
  const id = crypto.randomUUID();
  await store.insert({ id, userId, rulesJson: JSON.stringify(validated), createdAt: new Date().toISOString(), revision: 1 });
  return { draftId: id, rule: validated, revision: 1, reviewPath: draftReviewPath(id) };
}

export async function readPlaylistDraft(id: string, userId: string, store: PlaylistDraftStore) {
  if (!userId.trim() || !z.string().uuid().safeParse(id).success) return null;
  const row = await store.findOwned(id, userId);
  if (!row || row.userId !== userId || row.id !== id || !Number.isSafeInteger(row.revision) || row.revision < 1) return null;
  try {
    const parsed = preparePlaylistDraftSchema.safeParse({ rule: JSON.parse(row.rulesJson) });
    return parsed.success ? { draftId: id, rule: parsed.data.rule, revision: row.revision, reviewPath: draftReviewPath(id) } : null;
  } catch { return null; }
}

export async function loadPlaylistDraft(id: string, userId: string, store: PlaylistDraftStore): Promise<PlaylistRule | null> {
  return (await readPlaylistDraft(id, userId, store))?.rule ?? null;
}

export async function updatePlaylistDraft(input: z.infer<typeof updatePlaylistDraftSchema>, userId: string, store: PlaylistDraftStore) {
  const { draftId, expectedRevision, rule } = updatePlaylistDraftSchema.parse(input);
  const current = await readPlaylistDraft(draftId, userId, store);
  if (!current) return { status: "unavailable" as const };
  if (current.revision !== expectedRevision) return { status: "conflict" as const };
  // The revision predicate must be part of the UPDATE, not just this earlier read.
  const updated = await store.updateOwned(draftId, userId, expectedRevision, JSON.stringify(rule));
  if (!updated) return { status: "conflict" as const };
  return { status: "updated" as const, draft: { draftId, rule, revision: expectedRevision + 1, reviewPath: draftReviewPath(draftId) } };
}
