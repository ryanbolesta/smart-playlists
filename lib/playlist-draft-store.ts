import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { playlistDrafts } from "../db/schema";
import type { PlaylistDraftStore } from "./playlist-drafts.ts";

export function getPlaylistDraftStore(): PlaylistDraftStore {
  const db = getDb();
  return {
    async insert(draft) { await db.insert(playlistDrafts).values(draft); },
    async updateOwned(id, userId, expectedRevision, rulesJson) {
      const changed = await db.update(playlistDrafts)
        .set({ rulesJson, revision: sql`${playlistDrafts.revision} + 1` })
        .where(and(eq(playlistDrafts.id, id), eq(playlistDrafts.userId, userId), eq(playlistDrafts.revision, expectedRevision)))
        .returning({ id: playlistDrafts.id });
      return changed.length === 1;
    },
    async findOwned(id, userId) {
      return db.query.playlistDrafts.findFirst({ where: and(eq(playlistDrafts.id, id), eq(playlistDrafts.userId, userId)) });
    },
  };
}
