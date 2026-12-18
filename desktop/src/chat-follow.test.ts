// Preserve the direction of a keyboard scroll even when its first tick is within tolerance.
import { afterEach, expect, it, vi } from "vitest";
import { atChatBottom, inspectActivity, returnedToBottom } from "./chat-follow";

afterEach(() => vi.unstubAllGlobals());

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

it.each([[400, true], [800, false]] as const)(
  "after opening and closing without scrolling, rechecks the collapsed height of %i before following",
  (height, expected) => {
    let frame!: FrameRequestCallback;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frame = callback; return 1; });
    const scroller = { clientHeight: 400, scrollHeight: 1000, scrollTop: 0 };
    let following = true;
    const toggle = (opening: boolean) => inspectActivity(opening,
      () => { following = false; }, () => { following = atChatBottom(scroller); });
    toggle(true);
    expect(following).toBe(false);
    toggle(false);
    expect(following).toBe(false);
    scroller.scrollHeight = height;
    frame(0);
    expect(following).toBe(expected);
  },
);
