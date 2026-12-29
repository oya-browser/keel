// Names in the café never cover each other or the Back button while there is room for them.
import { expect, it } from "vitest";
import { EDGE, settle, type Box } from "./labels";

const apart = (a: Box, b: Box) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
const back = { x: 12, y: 12, w: 110, h: 30 };

it("a label with nothing in its way stays above its person", () => {
  expect(settle({ x: 200, y: 90, w: 100, h: 24 }, [back], 600, 260)).toEqual({ x: 200, y: 90, w: 100, h: 24 });
});
it("everyone at one spot near the top is still readable, and clear of Back", () => {
  const taken: Box[] = [back];
  for (let n = 0; n < 6; n++) taken.push(settle({ x: 30, y: -10, w: 150, h: 40 }, taken, 360, 260));
  taken.forEach((a, i) => { taken.slice(i + 1).forEach((b) => expect(apart(a, b)).toBe(true)); expect(a.x).toBeGreaterThanOrEqual(EDGE); expect(a.y + a.h).toBeLessThanOrEqual(260 - EDGE); });
});
it("a name goes above its neighbour's rather than down over a face", () => {
  expect(settle({ x: 200, y: 90, w: 150, h: 40 }, [{ x: 120, y: 80, w: 100, h: 24 }], 230, 260).y).toBeLessThan(80);
});
it("a name put aside stays there until its own place is well clear", () => {
  const wanted = { x: 200, y: 90, w: 100, h: 24 }, last = { x: 0, y: 40 }, other = (y: number) => [{ x: 200, y, w: 100, h: 24 }];
  expect(settle(wanted, other(90), 600, 260, last).y).toBe(130); expect(settle(wanted, other(60), 600, 260, last).y).toBe(130);
  expect(settle(wanted, other(40), 600, 260, last).y).toBe(90); expect(settle(wanted, other(60), 600, 260).y).toBe(90);
});
it("with no free place it stays inside the picture", () => {
  expect(settle({ x: 50, y: -40, w: 80, h: 30 }, [{ x: 0, y: 0, w: 300, h: 200 }], 300, 200)).toEqual({ x: 50, y: EDGE, w: 80, h: 30 });
});
