// Line offsets come only from recorded patches or known whole files.
import { expect, it } from "vitest";
import { emptyLines, glance, replacement, unified, DIFF_ROWS } from "./edit-lines";
import { MAX_ACTIVITY_PREVIEW } from "./chat-constants";

it("keeps source that resembles metadata while skipping real file headers", () => {
  const patch = unified("--- a/src/a\n+++ b/src/a\n@@ -9,2 +12,2 @@ title\n same\n--- comment\n+++ comment\n\\ No newline at end of file\n");
  expect(patch).toMatchObject({ adds: 1, dels: 1 });
  expect(glance(patch!.rows)).toEqual([
    { kind: "ctx", text: "same", old: 9, new: 12 },
    { kind: "del", text: "-- comment", old: 10, new: null },
    { kind: "add", text: "++ comment", old: null, new: 13 },
  ]);
});

it("resets offsets at the next hunk and accepts an empty side", () => {
  const patch = unified("@@ -0,0 +1 @@\n+first\n@@ -9 +10 @@\n-before\n+after");
  expect(patch?.rows.at(-1)).toMatchObject({ new: 10, text: "after" });
  expect(patch).toMatchObject({ adds: 2, dels: 1 });
});

it.each(["+invented", "@@ -4 +5 @@\n-removed", "@@ -4 +5 @@\n-b\n+a\n+extra", "@@ -0 +0 @@\n-x\n+y", "@@ -1 +1 @@\n?"])(
  "omits counts and line positions for incomplete or invalid data %s", (patch) => expect(unified(patch)).toBeUndefined(),
);

it("centres a fragment on a late change without inventing an offset", () => {
  const same = "same\n".repeat(500);
  const out = emptyLines();
  expect(replacement(out, same + "before", same + "after")).toBe(true);
  expect(glance(out.rows).map((r) => r.text)).toEqual(["same", "before", "after"]);
  expect(out.rows.every((row) => row.old === null && row.new === null)).toBe(true);
});

it("limits large rows and long lines while retaining known counts", () => {
  const out = emptyLines();
  replacement(out, "", "a".repeat(MAX_ACTIVITY_PREVIEW - 1) + "🌻\n" + "line\n".repeat(550), 1);
  expect(out).toMatchObject({ clipped: true, adds: 551 });
  expect(out.rows).toHaveLength(DIFF_ROWS);
  expect(out.rows[0].text).toBe("a".repeat(MAX_ACTIVITY_PREVIEW - 1) + "…");
  expect(unified("+".repeat(1_100_000))).toBeUndefined();
});

it("does not let a long context prefix displace the first changed lines", () => {
  const diff = unified("@@ -1,501 +1,501 @@\n" + " same\n".repeat(500) + "-before\n+after");
  expect(diff?.clipped).toBe(true);
  expect(glance(diff!.rows).map((line) => line.text)).toEqual(["same", "before", "after"]);
});
