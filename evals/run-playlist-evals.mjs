import { DEFAULT_PLAYLIST_MODEL, interpretPlaylistRequest, PlaylistInterpreterError } from "../lib/playlist-interpreter.ts";
import { evaluatePlaylistInterpretation } from "./playlist-evaluation.mjs";
import { playlistRequestCases } from "./playlist-requests.mjs";

const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL?.trim() || DEFAULT_PLAYLIST_MODEL;

if (!apiKey?.trim()) {
  console.error("Set OPENAI_API_KEY in your environment or ignored .env.local file before running live evaluations. No API requests were made.");
  process.exitCode = 1;
} else {
  console.log(`Evaluating ${playlistRequestCases.length} synthetic playlist descriptions with ${model}. This makes paid OpenAI API requests and does not contact Spotify.`);
  let passed = 0;

  for (const testCase of playlistRequestCases) {
    try {
      const interpretation = await interpretPlaylistRequest({ prompt: testCase.prompt }, { apiKey, model });
      const result = evaluatePlaylistInterpretation(testCase.expected, interpretation);
      if (result.passed) {
        passed += 1;
        console.log(`PASS ${testCase.id}`);
      } else {
        console.error(`FAIL ${testCase.id}: ${result.mismatches.join(" ")}`);
      }
    } catch (error) {
      // Print only our sanitized error codes, never raw provider responses.
      const code = error instanceof PlaylistInterpreterError ? error.code : "unexpected_error";
      console.error(`FAIL ${testCase.id}: ${code}`);
      if (code === "not_configured" || code === "rate_limited" || code === "quota_exhausted") {
        console.error("Stopped remaining evaluations until API configuration or capacity is available.");
        break;
      }
    }
  }

  console.log(`${passed}/${playlistRequestCases.length} cases passed.`);
  if (passed !== playlistRequestCases.length) process.exitCode = 1;
}
