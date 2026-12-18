// Preserve the direction of a keyboard scroll even when its first tick is within tolerance.
import { expect, it } from "vitest";
import { returnedToBottom } from "./chat-follow";

const view = { scrollHeight: 1000, clientHeight: 400, scrollTop: 597.5 };

it("stays paused on the first small Arrow Up movement from the bottom", () => {
  expect(returnedToBottom(600, view)).toBe(false);
});

it("resumes on a downward scroll into the bottom tolerance", () => {
  expect(returnedToBottom(560, view)).toBe(true);
});

it("keeps following paused during a partial return or unchanged scroll position", () => {
  expect(returnedToBottom(500, { ...view, scrollTop: 560 })).toBe(false);
  expect(returnedToBottom(view.scrollTop, view)).toBe(false);
});
