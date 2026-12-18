// The shared presentation must agree for live calls and provider transcripts.
import { expect, it } from "vitest";
import { editPreview } from "./edit-preview";
import { DIFF_ROWS } from "./edit-lines";
import type { Call } from "./reduce";

const call = (input: Call["input"], tool = "Edit"): Call => ({ id: "patch", tool, state: "ok", input, subject: "", writes: [] });
const patch = "@@ -8 +8,2 @@\n-before\n+hello\n+world\n";
const add = { path: "a", kind: { type: "add" }, diff: "a\r\nb\r\n" };

it("summarises a Codex patch with a move, addition and deletion", () => {
  const edit = editPreview(call({ changes: [add, { path: "b", kind: { type: "delete" }, diff: "x" },
    { path: "c", kind: { type: "update", move_path: "d" }, diff: patch }] }));
  expect(edit).toMatchObject({ verb: "Edited", count: 3, totals: { adds: 4, dels: 2 }, proposed: false });
  expect(edit.files.map((f) => [f.verb, f.path])).toEqual([["Added", "a"], ["Deleted", "b"], ["Renamed", "c → d"]]);
  expect(edit.files.at(-1)?.lines?.rows.at(-1)).toMatchObject({ text: "world", new: 9 });
});

it("uses embedded Codex rollout content and unified_diff on replay", () => {
  const edit = editPreview(call({ changes: { a: { type: "add", content: "a\n" }, b: { type: "update", unified_diff: patch } } }));
  expect(edit.totals).toEqual({ adds: 3, dels: 1 });
});

it("does not sum partial, malformed or missing patches", () => {
  for (const bad of [null, { path: "b" }, { path: "b", diff: "@@ -1 +1 @@\n+x" }]) {
    expect(editPreview(call({ changes: [add, bad] })).totals).toBeUndefined();
  }
  expect(editPreview(undefined, ["legacy"])).toMatchObject({ verb: "Recorded", files: [{ path: "legacy" }], totals: undefined });
});

it.each([["running", "Editing…"], ["failed", "Edit failed"], ["interrupted", "Edit stopped"]] as const)(
  "labels a %s patch as proposed", (state, verb) => {
    expect(editPreview({ ...call({ changes: [add] }), state })).toMatchObject({ verb, proposed: true });
  },
);

it("uses Claude fragments, writes and Antigravity replacements without guessing line numbers", () => {
  const edit = editPreview(call({ file_path: "a", old_string: "x", new_string: "y\nz" }));
  expect(edit.totals).toEqual({ adds: 2, dels: 1 });
  expect(edit.files[0].lines?.rows[0].old).toBeNull();
  const replacement = { TargetContent: "x", ReplacementContent: "y", StartLine: 29 };
  const multi = editPreview(call({ TargetFile: "b", ReplacementChunks: [replacement] }, "MultiEdit"));
  expect(multi.files[0].lines?.rows[0]).toMatchObject({ old: 29, kind: "del", text: "x" });
  for (const input of [{ file_path: "a", content: "abc" }, { TargetFile: "a", CodeContent: "abc" }]) {
    expect(editPreview(call(input, "Write"))).toMatchObject({ verb: "Wrote", totals: { adds: 1, dels: 0 } });
  }
});

it("bounds an entire bulk disclosure and still previews the following file", () => {
  const edit = editPreview(call({ changes: [{ ...add, diff: "x\n".repeat(500) }, add] }));
  expect(edit.files.flatMap((file) => file.lines?.rows).length).toBeLessThanOrEqual(DIFF_ROWS);
  expect(edit.files[1].lines?.rows[0].text).toBe("a");
  expect(edit.totals?.adds).toBe(502);
});

it("keeps the actual change after three lines of leading context in the last available rows", () => {
  const update = { path: "b", kind: { type: "update" }, diff: "@@ -1,4 +1,4 @@\n a\n b\n c\n-before\n+after" };
  const edit = editPreview(call({ changes: [{ ...add, diff: "x\n".repeat(500) }, update] }));
  expect(edit.files[1].lines?.rows.map((line) => line.text)).toEqual(expect.arrayContaining(["before", "after"]));
  expect(edit.files.flatMap((file) => file.lines?.rows).length).toBeLessThanOrEqual(DIFF_ROWS);
  expect(edit.totals).toEqual({ adds: 501, dels: 1 });
});
