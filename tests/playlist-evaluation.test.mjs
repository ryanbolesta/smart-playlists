import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluatePlaylistInterpretation } from "../evals/playlist-evaluation.mjs";

const expected = { status: "ready", artists: ["Radiohead", "Blur"], genres: [], releaseYears: { from: 1990, to: 1999 }, limit: 30 };

function interpretation(overrides = {}) {
  return { result: { status: "ready", rule: { version: 1, name: "Any generated title", source: "catalog", artists: ["Radiohead", "Blur"], genres: [], releaseYears: { from: 1990, to: 1999 }, limit: 30, ...overrides } } };
}

describe("semantic evaluation scoring", () => {
  it("ignores title wording and artist order/case", () => {
    assert.equal(evaluatePlaylistInterpretation(expected, interpretation({ name: "Nineties favorites", artists: ["blur", "RADIOHEAD"] })).passed, true);
  });

  for (const overrides of [
    { artists: ["Radiohead"] },
    { artists: ["Radiohead", "Blur", "Oasis"] },
    { genres: ["rock"] },
    { releaseYears: { from: 1980, to: 1989 } },
    { limit: 50 },
  ]) {
    it(`fails on changed meaning: ${JSON.stringify(overrides)}`, () => {
      assert.equal(evaluatePlaylistInterpretation(expected, interpretation(overrides)).passed, false);
    });
  }

  it("fails on malformed output even when the requested fields are present", () => {
    assert.equal(evaluatePlaylistInterpretation(expected, interpretation({ neverPlayed: true })).passed, false);
  });

  it("fails when unsupported listening criteria are silently dropped", () => {
    assert.equal(evaluatePlaylistInterpretation({ status: "needs_clarification", unsupportedCriteria: ["lifetime_listening_history"] }, interpretation()).passed, false);
  });

  it("compares unsupported criterion codes independently of explanation wording", () => {
    const expectation = { status: "needs_clarification", unsupportedCriteria: ["lifetime_listening_history"] };
    const output = { result: { status: "needs_clarification", question: "Would you like to remove the lifetime listening requirement?", unsupportedCriteria: ["lifetime_listening_history"] } };
    assert.equal(evaluatePlaylistInterpretation(expectation, output).passed, true);
    assert.equal(evaluatePlaylistInterpretation(expectation, { result: { ...output.result, unsupportedCriteria: [] } }).passed, false);
  });
});
