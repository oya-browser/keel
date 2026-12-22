// Keep the set of runtimes with a persistent, steerable turn consistent across clients.
import { expect, test } from "vitest";
import { effortChoices, suggestFile, supportsSteering } from "./chat-constants";

test.each(["claude", "codex"])("%s accepts messages inside a running turn", (agent) => {
  expect(supportsSteering(agent)).toBe(true);
});

test.each(["opencode", "antigravity", "future"])("%s waits for the next turn", (agent) => {
  expect(supportsSteering(agent)).toBe(false);
});

test("both composers offer the highest distinct effort supported by the provider", () => {
  expect(effortChoices("codex")).toEqual(["low", "medium", "high", "xhigh"]);
  expect(effortChoices("claude")).toContain("max");
});

test("OpenCode offers effort once a model is chosen", () => {
  expect(effortChoices("opencode", "")).toEqual([]);
  expect(effortChoices("opencode", "a/b")).toContain("high");
});

test("file suggestions omit agent profiles even inside a nested project", () => {
  expect(suggestFile("sub/.claude/agents/review.md")).toBe(false);
  expect(suggestFile("sub/docs/review.md")).toBe(true);
});
