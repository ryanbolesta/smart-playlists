import {
  DEFAULT_PLAYLIST_LIMIT,
  MAX_PLAYLIST_LIMIT,
  MAX_PLAYLIST_FILTER_VALUES,
  MIN_RELEASE_YEAR,
  MAX_RELEASE_YEAR,
} from "./playlist-rules.ts";

export const playlistCapabilitiesTool = {
  name: "get_playlist_capabilities",
  description: "Describe the supported discovery playlist rules and limitations before preparing a playlist request. Read-only; does not access Spotify or create or save a draft.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export function getPlaylistCapabilities() {
  return {
    ruleVersion: 1,
    filters: {
      artists: { maxValues: MAX_PLAYLIST_FILTER_VALUES, matching: "Artist names match case-insensitively; aliases and fuzzy matches are not supported." },
      genres: { maxValues: MAX_PLAYLIST_FILTER_VALUES, matching: "Uses Spotify genre search, not verified per-track genre metadata. Results may be incomplete." },
      releaseYears: { min: MIN_RELEASE_YEAR, max: MAX_RELEASE_YEAR, inclusive: true, description: "Album release year; reissues may differ from original release. Express decades as inclusive ranges, for example 1990–1999." },
    },
    requiresAtLeastOneFilter: true,
    filterCombination: "Match any requested artist and any requested genre, within the year range when supplied.",
    sources: {
      liked: "Only songs currently in your liked songs.",
      new: "Exclude songs currently in your liked songs. This does not mean never listened to.",
      mixed: "Aim for half liked songs and half new discoveries; fill from either source when needed.",
    },
    legacySources: { catalog: "Accepted for older rules; catalog search without liked-song balancing. Prefer liked, new, or mixed for new requests." },
    size: { min: 1, max: MAX_PLAYLIST_LIMIT, default: DEFAULT_PLAYLIST_LIMIT, description: "Requested maximum, not a guarantee of enough matching tracks." },
    unsupported: ["lifetime_listening_history", "exact_play_count", "audio_features", "mood_or_similarity", "automatic_sync", "date_liked", "vocalist_credits"],
    workflow: {
      draftSavingAvailable: true,
      draftEditingAvailable: true,
      reviewRequired: true,
      automaticSync: false,
      description: "Call prepare_playlist_draft with a rule object to save a draft and receive an owner-only review link. Use get_playlist_draft to read saved rules and their revision; update_playlist_draft replaces the rules using expectedRevision and keeps the same link. Reload the website to review the latest saved rules and explicitly confirm one-time playlist creation.",
    },
  };
}
