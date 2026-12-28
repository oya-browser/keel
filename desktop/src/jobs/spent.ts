// How long a helper worked, over every run of it in one turn.
import type { Invocation } from "../subagents";

/** `ms` once every run ended; `since` while one works, shifted back by the time already spent. */
export interface Spent { ms?: number; since?: number }
type Span = [start: number, end: number];

const at = (stamp?: string | null) => (stamp ? Date.parse(stamp) : NaN);
const live = (run: Invocation) => run.status === "working" || run.status === "waiting";

/** Runs that overlap count once: two reviewers side by side for a minute took a minute. */
function covered(spans: Span[]): number {
  let total = 0, reach = -Infinity;
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, end - Math.max(start, reach));
    reach = Math.max(reach, end);
  }
  return total;
}

/** A run whose time was not reported makes the whole figure unknown, so none is given. */
export function spent(runs: Invocation[]): Spent {
  const active = runs.filter(live).map((run) => at(run.started));
  const settled = runs.filter((run) => !live(run)).map((run): Span => [at(run.started), at(run.finished)]);
  if (!runs.length || active.some(Number.isNaN) || settled.some(([a, b]) => Number.isNaN(a) || Number.isNaN(b))) return {};
  if (!active.length) return { ms: covered(settled) };
  const first = Math.min(...active);
  return { since: first - covered(settled.filter(([a]) => a < first).map(([a, b]) => [a, Math.min(b, first)])) };
}
