"use client";

import { Check, LoaderCircle, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { playlistInterpretationSchema, MAX_PLAYLIST_LIMIT, type PlaylistInterpretation, type PlaylistRule } from "../lib/playlist-rules";
import { ruleToEditor, validateRuleEditor, type PlaylistRuleEditor } from "../lib/playlist-rule-editor";

const examples = ["30 country songs from the 90s", "Songs by Radiohead or Blur", "Jazz released between 1960 and 1970"];
const inputClass = "mt-2 w-full rounded-md border border-[#8b9d83] bg-white px-3 py-2.5 text-base text-[#1d3519] shadow-[inset_0_1px_3px_rgba(0,0,0,.12)] focus:outline-none focus:ring-2 focus:ring-[#629b36] disabled:opacity-60";
const buttonClass = "inline-flex items-center justify-center gap-2 rounded-full border border-[#4e8e20] bg-[linear-gradient(#bcf18d,#83c940_46%,#518329)] px-5 py-3 text-base font-semibold text-[#18320f] shadow-[inset_0_1px_rgba(255,255,255,.9),0_2px_4px_rgba(0,0,0,.2)] hover:brightness-105 focus:outline-none focus:ring-2 focus:ring-[#437726] focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60";

export function PlaylistBuilder({ initialRule, draftId }: { initialRule?: PlaylistRule; draftId?: string }) {
  const [prompt, setPrompt] = useState("");
  const [interpretation, setInterpretation] = useState<PlaylistInterpretation["result"] | null>(() => initialRule ? { status: "ready", rule: initialRule } : null);
  const [editor, setEditor] = useState<PlaylistRuleEditor | null>(() => initialRule ? ruleToEditor(initialRule) : null);
  const [created, setCreated] = useState<{ playlistUrl: string; trackCount: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const [creationBlocked, setCreationBlocked] = useState(false);
  const [partialUrl, setPartialUrl] = useState<string | null>(null);
  const [needsSpotify, setNeedsSpotify] = useState(false);
  const creationLock = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => () => {
    const request = activeRequest.current;
    activeRequest.current = null;
    request?.abort();
  }, []);

  function changePrompt(value: string) {
    setPrompt(value);
    setInterpretation(null);
    setEditor(null);
    setCreated(null);
    setError(null);
    setEditError(null);
    setNeedsSignIn(false);
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working || !prompt.trim()) return;
    const controller = new AbortController();
    activeRequest.current?.abort();
    activeRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    setWorking(true);
    setNeedsSignIn(false);
    setError(null);
    setInterpretation(null);
    setEditor(null);
    setCreated(null);
    setEditError(null);
    try {
      const response = await fetch("/api/playlist-builder/interpret", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
        signal: controller.signal,
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setNeedsSignIn(response.status === 401);
        const message = typeof data === "object" && data !== null && "error" in data && typeof data.error === "string" ? data.error.slice(0, 400) : "Could not review your playlist. Please try again.";
        throw new Error(message);
      }
      const parsed = playlistInterpretationSchema.safeParse(data);
      if (!parsed.success) throw new Error("The draft could not be validated. Please try again.");
      if (controller.signal.aborted) return;
      setInterpretation(parsed.data.result);
      if (parsed.data.result.status === "ready") setEditor(ruleToEditor({ ...parsed.data.result.rule, source: parsed.data.result.rule.source === "catalog" ? "mixed" : parsed.data.result.rule.source }));
      window.requestAnimationFrame(() => reviewHeading.current?.focus());
    } catch (caught) {
      if (activeRequest.current !== controller) return;
      setError(controller.signal.aborted ? "The request took too long. Please try again." : caught instanceof Error ? caught.message : "Could not review your playlist.");
    } finally {
      window.clearTimeout(timeout);
      if (activeRequest.current === controller) {
        setWorking(false);
        activeRequest.current = null;
      }
    }
  }

  function edit(field: keyof PlaylistRuleEditor, value: string) {
    setEditor((current) => current ? { ...current, [field]: value } : current);
    setEditError(null);
    setCreated(null);
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || creationLock.current || creationBlocked || created) return;
    const parsed = validateRuleEditor(editor);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue.path[0];
      setEditError(field === "limit" ? `Choose a whole-number track limit from 1 to ${MAX_PLAYLIST_LIMIT}.` : field === "releaseYears" ? "Enter both four-digit years, with the start year no later than the end year, or leave both blank." : field === "artists" || field === "genres" ? "Enter up to five names per field, one per line, with no more than 100 characters per name." : field === "name" ? "Give the playlist a name of 1–100 characters." : issue.message);
      return;
    }
    setEditError(null);
    setNeedsSpotify(false);
    creationLock.current = true;
    setCreating(true);
    try {
      const response = await fetch("/api/playlist-builder/create", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsed.data),
      });
      const raw: unknown = await response.json();
      if (typeof raw !== "object" || raw === null) throw new Error("Invalid response");
      const data = raw as Record<string, unknown>;
      if (!response.ok) {
        setNeedsSpotify(data.code === "connect_spotify");
        setNeedsSignIn(response.status === 401);
        setCreationBlocked(data.code === "creation_uncertain" || data.code === "playlist_incomplete");
        if (typeof data.playlistUrl === "string" && /^https:\/\/open\.spotify\.com\/playlist\/[a-zA-Z0-9]+$/.test(data.playlistUrl)) setPartialUrl(data.playlistUrl);
        setEditError(typeof data.error === "string" ? data.error : "Playlist creation failed.");
        return;
      }
      if (typeof data.playlistUrl !== "string" || !/^https:\/\/open\.spotify\.com\/playlist\/[a-zA-Z0-9]+$/.test(data.playlistUrl) || typeof data.trackCount !== "number" || !Number.isInteger(data.trackCount) || data.trackCount < 1 || data.trackCount > MAX_PLAYLIST_LIMIT) throw new Error("Invalid response");
      setCreated({ playlistUrl: data.playlistUrl, trackCount: data.trackCount });
    } catch {
      setCreationBlocked(true);
      setEditError("Creation could not be confirmed. Check your Spotify library before starting again; the playlist may already exist.");
    } finally {
      creationLock.current = false;
      setCreating(false);
    }
  }

  return <section aria-labelledby="builder-title" className="rounded-lg border border-[#a7b695] bg-[linear-gradient(#fbfff4,#e1edd7)] p-5 text-[#1d3519] shadow-[inset_0_1px_white,0_3px_8px_rgba(0,0,0,.2)] sm:p-6">
    <div className="flex items-center gap-2"><Sparkles size={21} className="text-[#4e8e20]" aria-hidden="true" /><h2 id="builder-title" className="text-2xl font-semibold tracking-tight">Discover something new</h2></div>
    <p className="mt-2 text-base leading-6 text-[#465b40]">Describe artists, genres, or release years. Review the rules before anything is created.</p>
    {initialRule && <p role="status" className="mt-4 rounded-md border border-[#89a371] bg-[#eff9e7] p-3 text-base">Your assistant’s draft is ready to review below. Nothing has been created in Spotify. Edits here apply to this creation only. Reload to see the latest draft saved by your assistant; reloading discards unsaved edits.</p>}
    <form onSubmit={review} className="mt-5" aria-busy={working}><fieldset disabled={creating}>
      <label htmlFor="playlist-description" className="text-base font-semibold">What would you like to hear?</label>
      <textarea id="playlist-description" className={inputClass} rows={3} maxLength={2000} required value={prompt} disabled={working} onChange={(event) => changePrompt(event.target.value)} placeholder="Give me 30 country songs from the 90s." aria-describedby="builder-privacy" />
      <div className="mt-3 flex flex-wrap gap-2" aria-label="Example descriptions">{examples.map((example) => <button type="button" key={example} disabled={working} onClick={() => changePrompt(example)} className="rounded-md border border-[#9eb08f] bg-white/75 px-3 py-2 text-left text-sm text-[#36542a] hover:bg-white focus:outline-none focus:ring-2 focus:ring-[#629b36] disabled:opacity-60">{example}</button>)}</div>
      <p id="builder-privacy" className="mt-3 text-sm leading-5 text-[#536853]">Only your description is sent for interpretation. Your Spotify library and listening history aren’t shared.</p>
      <button type="submit" disabled={working || !prompt.trim()} className={`${buttonClass} mt-5 w-full sm:w-auto`}>{working && <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />}{working ? "Interpreting your description…" : "Review playlist"}</button>
      {error && <p className="mt-4 text-base leading-6 text-[#8a291e]" role="alert">{error}</p>}
      {needsSignIn && <a href={`/signin-with-chatgpt?return_to=${encodeURIComponent(draftId ? `/builder?draft=${encodeURIComponent(draftId)}` : "/builder")}`} target="_top" className="mt-3 inline-block text-base font-semibold text-[#36542a] underline underline-offset-4">Sign in to continue</a>}
    </fieldset></form>

    {interpretation && <div className="mt-6 border-t border-[#a7b695] pt-5" aria-live="polite">
      <h3 ref={reviewHeading} tabIndex={-1} className="text-lg font-semibold outline-none">{interpretation.status === "ready" ? "Review your rules" : interpretation.status === "needs_clarification" ? "One detail to clarify" : "Try a different description"}</h3>
      {interpretation.status !== "ready" ? <p className="mt-2 text-base leading-6 text-[#465b40]">{interpretation.status === "needs_clarification" ? interpretation.question : interpretation.reason} Update your description above, then review it again.</p> : editor && <form onSubmit={confirm} className="mt-4" aria-busy={creating}><fieldset disabled={creating || !!created || creationBlocked}>
        <fieldset className="mb-5"><legend className="text-base font-semibold">Song source</legend>
          <div className="mt-2 grid gap-2">{([["liked", "Songs from my Liked Songs only"], ["new", "New songs only"], ["mixed", "A mix of both"]] as const).map(([value, label]) => <label key={value} className="flex items-center gap-3 rounded-md border border-[#9eb08f] bg-white/75 px-3 py-3 text-base"><input type="radio" name="song-source" value={value} checked={editor.source === value} onChange={() => edit("source", value)} className="h-4 w-4 accent-[#518329]" />{label}</label>)}</div>
          <p className="mt-2 text-sm leading-5 text-[#536853]">“New” means not in your Liked Songs, not necessarily unheard. A mix aims for half of each, filling from either if needed.</p>
        </fieldset>
        <p className="mb-4 text-sm text-[#536853]">Artists and genres match any name within each field; different fields combine.</p>
        <label className="block text-base font-semibold">Playlist name<input className={inputClass} value={editor.name} maxLength={100} onChange={(event) => edit("name", event.target.value)} required /></label>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block text-base font-semibold">Artists <span className="font-normal text-[#536853]">(one per line)</span><textarea className={inputClass} rows={3} value={editor.artists} onChange={(event) => edit("artists", event.target.value)} /></label>
          <label className="block text-base font-semibold">Genres <span className="font-normal text-[#536853]">(one per line)</span><textarea className={inputClass} rows={3} value={editor.genres} onChange={(event) => edit("genres", event.target.value)} /></label>
        </div>
        <fieldset className="mt-4"><legend className="text-base font-semibold">Release years</legend><div className="grid grid-cols-2 gap-4">
          <label className="text-sm text-[#465b40]">From<input className={inputClass} type="number" min={1000} max={9999} step={1} value={editor.yearFrom} onChange={(event) => edit("yearFrom", event.target.value)} /></label>
          <label className="text-sm text-[#465b40]">Through<input className={inputClass} type="number" min={1000} max={9999} step={1} value={editor.yearTo} onChange={(event) => edit("yearTo", event.target.value)} /></label>
        </div><p className="mt-2 text-sm text-[#536853]">Both years are included. Leave both blank for any year.</p></fieldset>
        <label className="mt-4 block text-base font-semibold">Track limit<input className={`${inputClass} sm:max-w-40`} type="number" min={1} max={MAX_PLAYLIST_LIMIT} step={1} required value={editor.limit} onChange={(event) => edit("limit", event.target.value)} /></label>
        <p className="mt-4 text-sm leading-5 text-[#536853]">Creates a private playlist once, with up to your track limit. Genres follow Spotify’s search classification; release years may reflect reissues. This playlist won’t automatically sync.</p>
        <button type="submit" disabled={creating || !!created || creationBlocked} className={`${buttonClass} mt-5`}>{creating && <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />}{creating ? "Finding songs and creating…" : created ? "Playlist created" : "Create playlist in Spotify"}</button>
        </fieldset>
        {editError && <p role="alert" className="mt-4 text-base text-[#8a291e]">{editError}</p>}
        {needsSpotify && <p className="mt-3 text-base"><a href="/api/spotify/connect" target="_blank" rel="noreferrer" className="font-semibold underline">Connect Spotify in a new tab</a>, then return here and create your playlist.</p>}
        {partialUrl && <a href={partialUrl} target="_blank" rel="noreferrer" className="mt-3 inline-block text-base font-semibold underline">Check playlist in Spotify</a>}
        {created && <div role="status" className="mt-4 rounded-md border border-[#89a371] bg-[#eff9e7] p-4 text-base"><p className="flex items-center gap-2 font-semibold"><Check size={18} aria-hidden="true" /> Created with {created.trackCount} tracks</p><a href={created.playlistUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block font-semibold underline">Open playlist in Spotify</a></div>}
      </form>}
    </div>}
  </section>;
}
