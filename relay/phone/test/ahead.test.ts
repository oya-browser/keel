// Only the program redraws a mouse-aware terminal. A touch never moves its whole grid.
import { expect, test, vi } from "vitest";
import { drawAhead, wheelMotion } from "../src/ahead";

test("small moves accumulate by row, never across a reversal or a new gesture", () => {
  const send = vi.fn();
  const swipe = wheelMotion(send);
  for (const d of [8, 10, 11, -10, -8, -12]) swipe.drag(d, 18);
  swipe.stop();
  swipe.drag(-10, 18);
  expect(send.mock.calls).toEqual([[1], [-1]]);
});

test("a flick reports bounded wheel steps even if a single event spans a screen", () => {
  const send = vi.fn();
  const swipe = wheelMotion(send);
  swipe.drag(-1800, 18);
  swipe.drag(18, 18);
  expect(send.mock.calls).toEqual([[-1], [-1], [1]]);
});

test.each(["none", "vt200"])("a %s swipe never summons a keyboard or translates the prompt", (mode) => {
  const events = new EventTarget();
  const style = { transform: "" };
  const reports = vi.fn();
  const host = Object.assign(events, { style, querySelector: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 350, height: 360 }) });
  const term = { rows: 20, modes: { mouseTrackingMode: mode }, element: { dispatchEvent: reports } };
  vi.stubGlobal("WheelEvent", class { static DOM_DELTA_LINE = 1; });
  try {
    const swipe = drawAhead(term as never, host as never);
    const touch = (type: string, clientY: number) => events.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { touches: [{ clientY }] }));
    touch("touchstart", 200);
    expect(touch("touchmove", 110)).toBe(mode === "none");
    touch("touchend", 110);
    expect(reports).toHaveBeenCalledTimes(mode === "none" ? 0 : 2);
    expect(style.transform).toBe("");
    expect(events.dispatchEvent(new Event("click", { cancelable: true }))).toBe(false);
    swipe.dispose();
  } finally { vi.unstubAllGlobals(); }
});
