import { isDeepStrictEqual } from "node:util";
import { playlistInterpretationSchema } from "../lib/playlist-rules.ts";

function normalizedNames(values) {
  return [...new Set(values.map((value) => value.trim().toLowerCase()))].sort();
}

/** Compare meaning, ignoring playlist titles, explanation wording, and list order. */
export function evaluatePlaylistInterpretation(expected, output) {
  const parsed = playlistInterpretationSchema.safeParse(output);
  if (!parsed.success) return { passed: false, mismatches: ["Output does not satisfy the validated interpretation schema."] };

  const { result } = parsed.data;
  if (result.status !== expected.status) {
    return { passed: false, mismatches: [`Expected ${expected.status}, received ${result.status}.`] };
  }

  const mismatches = [];
  if (result.status === "ready") {
    for (const field of ["artists", "genres"]) {
      if (expected[field] !== undefined && !isDeepStrictEqual(normalizedNames(result.rule[field]), normalizedNames(expected[field]))) {
        mismatches.push(`${field} do not match the requested values.`);
      }
    }
    for (const field of ["releaseYears", "limit", "source"]) {
      if (expected[field] !== undefined && !isDeepStrictEqual(result.rule[field], expected[field])) {
        mismatches.push(`${field} does not match the request.`);
      }
    }
  } else {
    for (const criterion of expected.unsupportedCriteria ?? []) {
      if (!result.unsupportedCriteria.includes(criterion)) {
        mismatches.push(`Missing unsupported criterion: ${criterion}.`);
      }
    }
  }

  return { passed: mismatches.length === 0, mismatches };
}
