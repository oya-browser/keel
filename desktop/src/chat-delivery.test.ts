// Only an open agent turn accepts steering. Display observations cannot release a message.
import { expect, it } from "vitest";
import { canDrain, canSteer, memberInstructions, queuedMessage, stoppedDraft } from "./chat-delivery";
import { applyFact, applyFrames } from "./reduce";
import type { Lane } from "./store";

const message = { prompt: "First", ownsDraft: true, attachments: [], references: [] };
const conv = applyFrames({ turns: [] }, [{ turn: "t", op: "open", prompt: "Do work" }]);
const lane: Lane = { id: "a", project: "/", interface: "chat", title: "Test", known: true, managed: true, running: true, loaded: true,
  isolated: false, agent: "codex", pending: [], jobs: [], queued: [], conv };

it("reserves steering for plain input during an open agent turn", () => {
  expect(canSteer(lane, "Hello", message)).toBe(true);
  expect(canSteer(lane, "/cost", message)).toBe(false);
  expect(canSteer(lane, "Hello", { ...message, system: "context" })).toBe(false);
  expect(canSteer(lane, "Hello", { ...message, references: [{ project: "/", path: "a.ts" }] })).toBe(false);
  const checking = applyFact(conv, { turn: "t", kind: "turn.gate", status: "running" });
  expect(canSteer({ ...lane, conv: checking }, "Hello", message)).toBe(false);
});

it("requires an idle, connected and loaded lane regardless of display activity", () => {
  const ready = { ...lane, running: false, queued: [queuedMessage(message)] };
  expect(canDrain(ready)).toBe(true);
  for (const blocked of ["submitting", "running", "elsewhere", "disconnected"]) expect(canDrain({ ...ready, [blocked]: true })).toBe(false);
  expect(canDrain({ ...ready, loaded: false })).toBe(false);
});

it("offers Queue only for recognized member mentions that require instructions", () => {
  const profiles = [{ name: "pm" }];
  const prompt = "@pm, review";
  const system = memberInstructions(prompt, profiles);
  expect(system).toContain("`pm`");
  expect(canSteer(lane, prompt, { ...message, system })).toBe(false);
  const file = "@src/pm.ts";
  expect(canSteer(lane, file, { ...message, system: memberInstructions(file, profiles) })).toBe(true);
});

it("Stop preserves newer input and recovers only missing fields from a pending draft", () => {
  const file = { name: "photo", path: "photo.png" };
  const reference = { path: "a.ts", project: "/" };
  const current = { ...lane, draft: "New text", attachments: [file], references: [] };
  const pending = { ...message, draftText: "First", attachments: [file], references: [reference] };
  expect(stoppedDraft(current, pending)).toEqual({ draft: "New text\n\nFirst", attachments: [file], references: [reference] });
});
