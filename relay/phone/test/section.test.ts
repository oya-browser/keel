// A failed Changes subsection retries its own URL and ignores a response after navigation.
import { expect, test, vi } from "vitest";
import { loadSection } from "../src/section";

test("a failed file retry replaces only that file, never a newer checkout", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("drop")).mockResolvedValueOnce("old").mockResolvedValueOnce("fresh");
  const show = vi.fn();
  const path = "/api/git/diff?path=one";
  loadSection({ read }, path, show);
  await Promise.resolve();
  expect(show).toHaveBeenCalledWith("failed");
  loadSection({ read }, path, show)();
  loadSection({ read }, path + "&wt=new", show);
  await Promise.resolve();
  expect(show.mock.calls).toEqual([["failed"], ["fresh"]]);
  expect(read.mock.calls).toEqual([[path], [path], [path + "&wt=new"]]);
});
