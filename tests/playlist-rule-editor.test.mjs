import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ruleToEditor, validateRuleEditor } from "../lib/playlist-rule-editor.ts";

const rule = { version: 1, name: "90s Country", source: "catalog", artists: [], genres: ["country"], releaseYears: { from: 1990, to: 1999 }, limit: 30 };
const editor = ruleToEditor(rule);

describe("editable rule review", () => {
  for (const source of ["liked", "new", "mixed"]) it(`preserves selected source ${source}`, () => {
    assert.equal(validateRuleEditor({ ...editor, source }).data.source, source);
  });
  it("rejects unknown source values", () => assert.equal(validateRuleEditor({ ...editor, source: "history" }).success, false));
  it("preserves the generated rule through an unchanged review", () => {
    assert.deepEqual(validateRuleEditor(editor).data, rule);
  });

  it("supports valid user edits without another model request", () => {
    const parsed = validateRuleEditor({ ...editor, name: " New name ", genres: "country\nfolk", yearFrom: "1980", yearTo: "1989", limit: "50" });
    assert.equal(parsed.success, true);
    assert.equal(parsed.data.name, "New name");
    assert.deepEqual(parsed.data.genres, ["country", "folk"]);
    assert.deepEqual(parsed.data.releaseYears, { from: 1980, to: 1989 });
    assert.equal(parsed.data.limit, 50);
  });

  it("preserves commas inside artist names and separates only on newlines", () => {
    const parsed = validateRuleEditor({ ...editor, artists: "Earth, Wind & Fire\r\n\n  Chicago  \n" });
    assert.deepEqual(parsed.data.artists, ["Earth, Wind & Fire", "Chicago"]);
  });

  it("allows removing the year range while retaining a genre filter", () => {
    assert.equal(validateRuleEditor({ ...editor, yearFrom: "", yearTo: " " }).data.releaseYears, null);
  });

  it("renders an unspecified year range as two blank fields", () => {
    const fields = ruleToEditor({ ...rule, releaseYears: null });
    assert.equal(fields.yearFrom, "");
    assert.equal(fields.yearTo, "");
  });

  for (const changes of [
    { yearFrom: "" },
    { yearTo: "" },
    { yearFrom: "2000", yearTo: "1990" },
    { yearFrom: "90" },
    { yearFrom: "1990.5" },
    { yearFrom: "1990abc" },
    { limit: "" },
    { limit: "0" },
    { limit: "101" },
    { limit: "30.5" },
    { limit: "0x1e" },
    { limit: "3e1" },
    { genres: "", artists: "", yearFrom: "", yearTo: "" },
    { name: " " },
    { artists: "A\nB\nC\nD\nE\nF" },
  ]) {
    it(`rejects invalid edits: ${JSON.stringify(changes)}`, () => {
      assert.equal(validateRuleEditor({ ...editor, ...changes }).success, false);
    });
  }
});
