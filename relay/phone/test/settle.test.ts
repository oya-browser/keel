// A terminal opened on the phone is shown after a pause in its output, and never later than the
// ceiling: not even for an agent whose terminal never pauses.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BURST_LIMIT_MS, CEILING_MS, QUIET_MS, settle } from "../src/settle";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("keeps a burst of legacy history hidden past the empty-grid timer until a quiet interval", () => {
  const show = vi.fn();
  const grid = settle(show);
  grid.resize();
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(32);
    grid.burst();
  }
  expect(show).not.toHaveBeenCalled();
  vi.advanceTimersByTime(QUIET_MS);
  expect(show).toHaveBeenCalledOnce();
});

it("a continuously redrawing legacy terminal still becomes usable by the burst deadline", () => {
  const show = vi.fn();
  const grid = settle(show);
  for (let at = 0; at < BURST_LIMIT_MS; at += 100) {
    grid.burst();
    vi.advanceTimersByTime(100);
  }
  expect(show).toHaveBeenCalledOnce();
});

it("reveals an empty grid after a short pause", () => {
  const show = vi.fn();
  const s = settle(show);
  s.resize();
  vi.advanceTimersByTime(QUIET_MS - 1);
  expect(show).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenCalledTimes(1);
});

it("shows a terminal that never pauses at the ceiling, resize or not", () => {
  const show = vi.fn();
  const s = settle(show);
  s.resize();
  // A working timer redrawn every ~100 ms, and the phone resizing right after opening.
  for (let at = 0; at < CEILING_MS; at += 100) {
    if (at === 200) s.resize();
    s.output();
    vi.advanceTimersByTime(100);
  }
  expect(show).toHaveBeenCalledTimes(1);
});

it("shows an ended terminal at once, and only once", () => {
  const show = vi.fn();
  const s = settle(show);
  s.stop();
  s.output();
  vi.advanceTimersByTime(CEILING_MS * 2);
  expect(show).toHaveBeenCalledTimes(1);
});

it("reveals the first parsed output without waiting for the next timer", () => {
  const show = vi.fn();
  const s = settle(show);
  s.resize();
  s.output();
  expect(show).toHaveBeenCalledOnce();
  s.output();
  vi.advanceTimersByTime(CEILING_MS);
  expect(show).toHaveBeenCalledOnce();
});
