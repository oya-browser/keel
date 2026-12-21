// The chat turn footer says only what the agent reported.
import { describe, expect, it } from "vitest";
import { duration, isAgentWarning, isSleepWarning, turnFacts } from "./turn-facts";

it("recognizes the precise mid-response sleep warning without swallowing other diagnostics", () => {
  const warning = "API Error: Your computer went to sleep mid-response. The response above may be incomplete.";
  expect(isSleepWarning(`  ${warning}\n`)).toBe(true);
  expect(isSleepWarning(`${warning} Another error occurred.`)).toBe(false);
  expect(isSleepWarning("API Error: Your computer went to sleep")).toBe(false);
  expect(isSleepWarning("API Error: Connection lost")).toBe(false);
});

describe("isAgentWarning", () => {
  const warning = "There's an issue with the selected model (astr). It may not exist or you may not have access to it.";

  it.each(["astr", "claude-sonnet-4.5"])("recognizes the complete access warning for %s", (model) => {
    expect(isAgentWarning(`  ${warning.replace("astr", model)}\n`)).toBe(true);
  });

  it.each(["", "   ", "a\nb", "a\rb", "a(b)", "a) (b"])("keeps malformed model names reportable: %j", (model) => {
    expect(isAgentWarning(warning.replace("astr", model))).toBe(false);
  });

  it.each([`API Error: ${warning}`, `${warning} Request failed.`, warning.split(". ")[0]])(
    "keeps extra diagnostics and incomplete warnings reportable: %s", (message) => {
      expect(isAgentWarning(message)).toBe(false);
    },
  );
});

describe("turnFacts", () => {
  it("says duration, tokens, cost and context", () => {
    expect(turnFacts({ context: 42_000, input: 1200, output: 340, cache_read: 30_000, cache_write: 0, cost: 0.0421 }, 83_000)).toEqual(["1m 23s", "31k in · 340 out", "$0.042", "42k context"]);
  });
  it("says nothing it was not told", () => {
    expect(turnFacts(undefined, undefined)).toEqual([]);
  });
});

describe("duration", () => {
  it("reads as part of a sentence", () => {
    expect(duration(83_000)).toBe(" in 1m 23s");
    expect(duration(undefined)).toBe("");
    expect(duration(119_700)).toBe(" in 2m 0s");
  });
});
