import Link from "next/link";
import { PlaylistBuilder } from "../../components/playlist-builder";
import { requireChatGPTUser } from "../chatgpt-auth";
import { draftReviewPath, loadPlaylistDraft } from "../../lib/playlist-drafts";
import { getPlaylistDraftStore } from "../../lib/playlist-draft-store";
import type { PlaylistRule } from "../../lib/playlist-rules";

export const dynamic = "force-dynamic";

export default async function BuilderPage({ searchParams }: { searchParams: Promise<{ draft?: string | string[] }> }) {
  const { draft } = await searchParams;
  const draftId = typeof draft === "string" ? draft : null;
  let initialRule: PlaylistRule | null = null;
  let draftError: string | null = null;
  if (draft !== undefined) {
    const user = await requireChatGPTUser(draftId ? draftReviewPath(draftId) : "/builder");
    try {
      initialRule = draftId ? await loadPlaylistDraft(draftId, user.userId, getPlaylistDraftStore()) : null;
      if (!initialRule) draftError = "This draft is unavailable for your account. Ask your assistant to prepare a new draft, or start a new playlist below.";
    } catch {
      draftError = "We couldn’t load your draft. Try refreshing the page. No playlist has been created.";
    }
  }
  return <main className="metal-background min-h-screen px-6 py-8 font-['Lucida_Grande','Trebuchet_MS',Arial,sans-serif]">
    <div className="mx-auto max-w-2xl">
      <Link href="/" className="text-base font-semibold text-white underline decoration-white/50 underline-offset-4">Smart Playlists</Link>
      <h1 className="mb-6 mt-10 text-4xl font-semibold tracking-tight text-white">Build a discovery playlist</h1>
      {draftError && <p role="alert" className="mb-5 rounded-md border border-[#a7b695] bg-[#fbfff4] p-4 text-base text-[#8a291e]">{draftError}</p>}
      <PlaylistBuilder key={draftId ?? "new"} initialRule={initialRule ?? undefined} draftId={initialRule ? draftId ?? undefined : undefined} />
    </div>
  </main>;
}
