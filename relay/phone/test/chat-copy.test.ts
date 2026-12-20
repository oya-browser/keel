// Exercise permission denial and missing clipboard support without using a real clipboard.
import { afterEach, expect, test, vi } from "vitest";
import { copyText } from "../src/chat-copy";

afterEach(() => vi.unstubAllGlobals());

test("copy preserves the complete recorded output", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const output = "line\n".repeat(200);
  expect(await copyText(output)).toBe("Copied");
  expect(writeText).toHaveBeenCalledWith(output);
});

test("missing or denied access gives actionable feedback", async () => {
  vi.stubGlobal("navigator", {});
  expect(await copyText("text")).toContain("Select the text");
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
  expect(await copyText("text")).toContain("Select the text");
});
