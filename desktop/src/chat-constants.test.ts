// Keep the set of runtimes with a persistent, steerable turn consistent across clients.
import { expect, test } from "vitest";
import { supportsSteering } from "./chat-constants";

test.each(["claude", "codex"])("%s accepts messages inside a running turn", (agent) => {
  expect(supportsSteering(agent)).toBe(true);
});

test.each(["opencode", "antigravity", "future"])("%s waits for the next turn", (agent) => {
  expect(supportsSteering(agent)).toBe(false);
});
