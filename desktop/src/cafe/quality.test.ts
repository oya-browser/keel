// Quality only goes down, one step for each three slow seconds, and then the café says it is slow.
import { expect, it } from "vitest";
import { FULL, pace, type Pace } from "./quality";

const run = (from: Pace, took: number, seconds: number, start = 0) => { let now = start, at = from; while (now < start + seconds * 1000) { now += took; at = pace(at, took, 16, now); } return at; };
it("ignores a single slow frame", () => {
  expect(pace(pace(FULL, 200, 16, 0), 16, 16, 20)).toEqual({ level: 0, slow: false });
});
it("drops a step after three slow seconds and gives up after the last", () => {
  expect(run(FULL, 50, 3.5).level).toBe(1);
  expect(run(FULL, 50, 7).level).toBe(2);
  expect(run(FULL, 50, 12)).toMatchObject({ level: 2, slow: true });
});
it("never climbs back", () => {
  expect(run(run(FULL, 50, 3.5), 16, 10, 4000).level).toBe(1);
});
