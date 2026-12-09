import { z } from "zod";

export const DEFAULT_PLAYLIST_LIMIT = 30;
export const MAX_PLAYLIST_LIMIT = 100;
export const MAX_PLAYLIST_FILTER_VALUES = 5;
export const MIN_RELEASE_YEAR = 1000;
export const MAX_RELEASE_YEAR = 9999;

export const playlistInterpretRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(2_000),
}).strict();

const releaseYearSchema = z.number().int().min(MIN_RELEASE_YEAR).max(MAX_RELEASE_YEAR);

/**
 * The data shape shared with the model. Every field is required so that it can
 * be represented by a strict JSON schema; null/empty arrays mean no filter.
 * Artist and genre values are names, never model-generated Spotify IDs.
 */
function createRuleShape(textSchema: z.ZodString) {
  return z.object({
    version: z.literal(1),
    name: textSchema,
    source: z.enum(["catalog", "liked", "new", "mixed"]),
    artists: z.array(textSchema).max(MAX_PLAYLIST_FILTER_VALUES),
    genres: z.array(textSchema).max(MAX_PLAYLIST_FILTER_VALUES),
    releaseYears: z.object({
      from: releaseYearSchema,
      to: releaseYearSchema,
    }).strict().nullable(),
    limit: z.number().int().min(1).max(MAX_PLAYLIST_LIMIT),
  }).strict();
}

const playlistRuleShapeSchema = createRuleShape(z.string().min(1).max(100));

type PlaylistRuleShape = z.infer<typeof playlistRuleShapeSchema>;

function validateRule(
  rule: PlaylistRuleShape,
  context: z.RefinementCtx,
) {
  if (rule.artists.length === 0 && rule.genres.length === 0 && rule.releaseYears === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [],
      message: "Choose at least one artist, genre, or release-year range.",
    });
  }

  if (rule.releaseYears !== null && rule.releaseYears.from > rule.releaseYears.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["releaseYears", "to"],
      message: "The end year must be on or after the start year.",
    });
  }
}

/** Use this at the creation boundary, including after the user edits a draft. */
export const playlistRuleSchema = createRuleShape(z.string().trim().min(1).max(100)).superRefine((rule, context) => {
  validateRule(rule, context);
});

const unsupportedCriterionSchema = z.enum([
  "lifetime_listening_history",
  "exact_play_count",
  "audio_features",
  "mood_or_similarity",
  "automatic_sync",
  "other",
]);

/**
 * Model-facing shape. The object wrapper keeps the root compatible with strict
 * Structured Outputs while allowing a different payload for each result type.
 * Non-ready results intentionally have no executable rule.
 */
function createInterpretationShape(normalize: boolean) {
  const explanationSchema = (normalize ? z.string().trim() : z.string()).min(1).max(1_000);
  return z.object({
    result: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("ready"),
        rule: normalize ? playlistRuleSchema : playlistRuleShapeSchema,
      }).strict(),
      z.object({
        status: z.literal("needs_clarification"),
        question: explanationSchema,
        unsupportedCriteria: z.array(unsupportedCriterionSchema).max(10),
      }).strict(),
      z.object({
        status: z.literal("unsupported"),
        reason: explanationSchema,
        unsupportedCriteria: z.array(unsupportedCriterionSchema).min(1).max(10),
      }).strict(),
    ]),
  }).strict();
}

export const playlistInterpretationOutputSchema = createInterpretationShape(false);

/** Validate model output here before exposing a draft as ready for review. */
export const playlistInterpretationSchema = createInterpretationShape(true);

export type PlaylistRule = z.infer<typeof playlistRuleSchema>;
export type PlaylistInterpretation = z.infer<typeof playlistInterpretationSchema>;
export type UnsupportedPlaylistCriterion = z.infer<typeof unsupportedCriterionSchema>;
