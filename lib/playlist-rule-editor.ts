import { playlistRuleSchema, type PlaylistRule } from "./playlist-rules.ts";

export type PlaylistRuleEditor = {
  source: PlaylistRule["source"];
  name: string;
  artists: string;
  genres: string;
  yearFrom: string;
  yearTo: string;
  limit: string;
};

export function ruleToEditor(rule: PlaylistRule): PlaylistRuleEditor {
  return {
    source: rule.source,
    name: rule.name,
    artists: rule.artists.join("\n"),
    genres: rule.genres.join("\n"),
    yearFrom: rule.releaseYears ? String(rule.releaseYears.from) : "",
    yearTo: rule.releaseYears ? String(rule.releaseYears.to) : "",
    limit: String(rule.limit),
  };
}

function wholeNumber(value: string) {
  return /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN;
}

function lines(value: string) {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** Revalidate edits independently of the model's original draft. */
export function validateRuleEditor(editor: PlaylistRuleEditor) {
  return playlistRuleSchema.safeParse({
    version: 1,
    source: editor.source,
    name: editor.name,
    artists: lines(editor.artists),
    genres: lines(editor.genres),
    releaseYears: !editor.yearFrom.trim() && !editor.yearTo.trim() ? null : {
      from: wholeNumber(editor.yearFrom),
      to: wholeNumber(editor.yearTo),
    },
    limit: wholeNumber(editor.limit),
  });
}
