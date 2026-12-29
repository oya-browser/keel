// Points are earned once, by things that really finished.
import { expect, it } from "vitest";
import { checksFailed, levelOf, tally, winsOf } from "./score";
import type { Job, Stage, StageState } from "../jobs";

const job = (main: StageState, helper: StageState, checks?: StageState): Job => ({ turn: "t", ask: "x", state: main, cut: false, stages: [["main", "main", main], ["helper:qa", "helper", helper], ...(checks ? [["checks", "checks", checks]] : [])].map(([id, kind, state]) => ({ id, kind, role: id, runs: 1, state, label: state }) as Stage) });
const none = { points: 0, streak: 0, counted: [] };

it("a helper finishing, checks passing and a clean job each count", () => {
  expect(winsOf(job("steady", "working"), job("working", "done")).map((win) => win.points)).toEqual([10]);
  expect(winsOf(job("done", "done", "working"), job("done", "done", "done")).map((win) => [win.points, !!win.party])).toEqual([[50, false], [25, true]]);
});
it("a job that finished while the café was closed still counts, once", () => {
  const wins = winsOf(undefined, job("done", "done", "done")), once = tally(none, wins);
  expect(once.points).toBe(85); expect(tally(once, wins).points).toBe(85); expect(checksFailed(undefined, job("done", "done", "failed"))).toBe(false);
});
it("the same turn number in two conversations is two jobs", () => {
  const at = (startedAt: string) => winsOf(undefined, { ...job("done", "done"), startedAt });
  expect(tally(tally(none, at("2026-12-28T10:00:00Z")), at("2026-12-28T11:00:00Z")).points).toBe(20);
});
it("a job with a failure or failed checks is not won", () => {
  expect(winsOf(job("working", "failed"), job("done", "failed", "done")).some((win) => win.party)).toBe(false);
  expect(winsOf(job("working", "done"), job("done", "done", "failed"))).toEqual([]); expect(checksFailed(job("working", "done"), job("done", "done", "failed"))).toBe(true);
});
it("the same win never counts twice, and a failure ends the streak", () => {
  const wins = winsOf(job("done", "done", "working"), job("done", "done", "done")), once = tally(none, wins);
  expect(tally(once, wins)).toEqual(once); expect(once).toMatchObject({ points: 75, streak: 1 }); expect(tally(once, [], true).streak).toBe(0);
});
it("levels take longer as they go", () => { expect([0, 99, 100, 299, 300].map((points) => levelOf(points).level)).toEqual([1, 1, 2, 2, 3]); });
