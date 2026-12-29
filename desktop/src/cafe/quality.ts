// Steps the picture down when this computer cannot keep up, and never back up, which would flicker.
import { QUALITY_STEPS, SLOW_FACTOR, SLOW_MS } from "./constants";

/** `level` 0 is everything; past the last step there is nothing left to drop and `slow` says so. */
export interface Pace { level: number; slow: boolean; since?: number }
export const FULL: Pace = { level: 0, slow: false };

/** `took` is the time since the last frame, `target` what it should have been, both in ms. */
export function pace(before: Pace, took: number, target: number, now: number): Pace {
  if (before.slow) return before;
  if (took <= target * SLOW_FACTOR) return before.since === undefined ? before : { level: before.level, slow: false };
  if (before.since === undefined) return { ...before, since: now };
  if (now - before.since < SLOW_MS) return before;
  return before.level < QUALITY_STEPS ? { level: before.level + 1, slow: false } : { level: before.level, slow: true };
}
