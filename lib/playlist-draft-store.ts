import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import { playlistDrafts } from "../db/schema";
import type { PlaylistDraftStore } from "./playlist-drafts.ts";

export function getPlaylistDraftStore(): PlaylistDraftStore {
  const db = getDb();
  return {
    async insert(draft) { await db.insert(playlistDrafts).values(draft); },
    async findOwned(id, userId) {
      return db.query.playlistDrafts.findFirst({ where: and(eq(playlistDrafts.id, id), eq(playlistDrafts.userId, userId)) });
    },
  };
}
