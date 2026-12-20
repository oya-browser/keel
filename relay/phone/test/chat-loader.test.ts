// Failed imports are retryable at a fresh built URL, without recreating the composer.
import { afterEach, expect, test, vi } from "vitest";
import { chatLoader, retryAsset } from "../src/chat-loader";

afterEach(() => vi.unstubAllGlobals());

test("the retry target stays within the same published assets and changes after each failure", () => {
  const file = "chat-views-123ABC.js";
  expect(retryAsset("chat-views", file, 1)).toBe(new URL("../src/" + file + "?retry=1", import.meta.url).href);
  expect(retryAsset("chat-views", file, 2)).toBe(new URL("../src/" + file + "?retry=2", import.meta.url).href);
  for (const invalid of ["../" + file, "https://example.org/" + file, "chat-views-123.js?x", "suggestions-AB.js"])
    expect(retryAsset("chat-views", invalid, 1)).toBeUndefined();
});

test("approvals and the transcript share one load and a failed load does not poison retries", async () => {
  vi.stubGlobal("document", { querySelector: () => null });
  const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("ready");
  const open = chatLoader("chat-views", load);
  const first = open();
  expect(open()).toBe(first);
  await expect(first).rejects.toThrow("offline");
  expect(await open()).toBe("ready");
  expect(await open()).toBe("ready");
  expect(load).toHaveBeenCalledTimes(2);
});
