// How far a redraw moved the screen, read from its rows: what lets a swipe be drawn ahead.
import { describe, expect, it } from "vitest";
import { drawAhead, movedBy } from "../src/ahead";

const history = Array.from({ length: 20 }, (_, i) => `line ${i}`);
const prompt = ["─────", "❯ ", "─────"];
const screen = (top: number) => [...history.slice(top, top + 10), ...prompt];

describe("movedBy", () => {
  it("reads a scroll back as rows moved down, under a prompt that stays", () => {
    expect(movedBy(screen(5), screen(4), 3)).toBe(1);
    expect(movedBy(screen(5), screen(2), 3)).toBe(3);
  });

  it("reads a scroll forward as rows moved up", () => {
    expect(movedBy(screen(4), screen(6), -2)).toBe(-2);
  });

  it("never reads further than the steps still pending", () => {
    expect(movedBy(screen(5), screen(1), 2)).toBe(0);
  });

  it("takes a redraw that did not scroll as no move", () => {
    const spun = [...screen(5)];
    spun[11] = "✻ Thinking…";
    expect(movedBy(screen(5), spun, 3)).toBe(0);
  });
});

it("ordinary output never scans the terminal rows when no swipe is pending", () => {
  let rows = 0;
  const term = { rows: 40, buffer: { active: { viewportY: 0, getLine: () => { rows++; } } } };
  const ahead = drawAhead(term as never, {} as HTMLElement);
  for (let i = 0; i < 1000; i++) ahead.redrawn();
  expect(rows).toBe(0);
});
