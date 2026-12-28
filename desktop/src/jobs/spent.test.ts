// Helper time is measured or absent, never estimated.
import { expect, it } from "vitest";
import type { Invocation } from "../subagents";
import { spent } from "./spent";

const T0 = Date.parse("2026-12-28T10:00:00Z");
const run = (from: number | null, to: number | null, status: Invocation["status"] = "done"): Invocation => ({ id: `${from}-${to}`, status, output: "available", started: from === null ? null : new Date(T0 + from * 1000).toISOString(), finished: to === null ? null : new Date(T0 + to * 1000).toISOString() });

it("counts overlapping runs once and leaves the gap between runs out", () => {
  expect(spent([run(0, 60), run(30, 90), run(200, 210)])).toEqual({ ms: 100_000 });
});
it("gives no figure when any run's time was not reported", () => {
  expect(spent([run(0, 60), run(null, 90)])).toEqual({}); expect(spent([run(0, null)])).toEqual({});
  expect(spent([run(null, null, "working")])).toEqual({}); expect(spent([])).toEqual({});
});
it("runs a clock from the live start, set back by the time already spent", () => {
  expect(spent([run(0, 20), run(100, null, "working")])).toEqual({ since: T0 + 80_000 });
  expect(spent([run(0, 200), run(100, null, "working")])).toEqual({ since: T0 });
});
