// More and the phone keyboard can each leave part of one row below the last full line.
import { expect, test } from "vitest";
import { terminalGrid } from "../src/terminal-grid";

test("the final status row fits the inner box when More leaves four pixels too little", () => {
  const frame = { width: 402, height: 600 };
  const box = { width: frame.width - 24, height: frame.height - 4 };
  const grid = terminalGrid(box, 8, 15);
  expect(grid).toEqual({ cols: 46, rows: 39 });
  expect(grid.rows * 15).toBeLessThanOrEqual(box.height);
});

test("a keyboard resize keeps all rows that fit exactly", () => {
  expect(terminalGrid({ width: 320, height: 270 }, 8, 15)).toEqual({ cols: 39, rows: 18 });
});
