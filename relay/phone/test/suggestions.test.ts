// Suggestions are local edits. Only the current checkout's file list needs a request.
import { expect, test, vi } from "vitest";
import { fileList, files, insert, matches, tokenAt } from "../src/suggestions";

test("a selection in the middle replaces the whole token while preserving surrounding prose", () => {
  const source = "look @old please";
  expect(insert(source, tokenAt(source, 7)!, "@a.ts")).toEqual({ text: "look @a.ts please", caret: 11 });
  expect(insert("/pl", tokenAt("/pl", 3)!, "/plan")).toEqual({ text: "/plan ", caret: 6 });
  expect(tokenAt("me@host", 7)).toBeUndefined();
  expect(tokenAt("https://", 8)).toBeUndefined();
});

test("matches are case insensitive and limited to eight", () => {
  const names = Array.from({ length: 20 }, (_, i) => "/Plan" + i);
  expect(matches(names, "/p")).toEqual(names.slice(0, 8));
  expect(matches([], "/")).toEqual([]);
});

test("the tree request uses the encoded checkout and skips folders, agent profiles and multiline paths", async () => {
  const read = vi.fn().mockResolvedValue([{ dir: true, path: "src", children: [
    { path: "src/file.ts" }, { path: "src/bad\nname" }, { path: ".claude/agents/helper.md" },
  ] }]);
  expect(await files({ read }, "a/b & c")).toEqual(["@src/file.ts"]);
  expect(read).toHaveBeenCalledWith("/api/tree?wt=a%2Fb+%26+c", undefined);
});

test("failed tree reads are retryable without a checkout parameter", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([]);
  await expect(files({ read })).rejects.toThrow("offline");
  expect(await files({ read })).toEqual([]);
  expect(read).toHaveBeenLastCalledWith("/api/tree", undefined);
});

test("edits reuse the in-flight checkout read and a late failure never evicts a newer result", async () => {
  let reject!: (reason: Error) => void;
  const read = vi.fn().mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }))
    .mockResolvedValue([{ path: "b.ts" }]);
  const cache = {};
  const first = fileList(cache, { read }, "left");
  expect(fileList(cache, { read }, "left")).toBe(first);
  const next = fileList(cache, { read }, "right");
  reject(new Error("old checkout"));
  await expect(first).rejects.toThrow("old checkout");
  expect(await next).toEqual(["@b.ts"]);
  expect(fileList(cache, { read }, "right")).toBe(next);
  expect(read).toHaveBeenCalledTimes(2);
});

test("a failed file list does not poison the cache when retrying the same checkout", async () => {
  const cache = {};
  const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([{ path: "file" }]);
  await expect(fileList(cache, { read })).rejects.toThrow("offline");
  expect(await fileList(cache, { read })).toEqual(["@file"]);
  expect(read).toHaveBeenCalledTimes(2);
});
