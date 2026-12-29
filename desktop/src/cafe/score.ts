// The café's score. Points come only from things that really finished, each counted once, and are
// kept on this computer. It is for fun: nothing in the app depends on it.
import type { Job } from "../jobs";

export interface Win { key: string; who: string; points: number; text: string; party?: boolean }
export interface Score { points: number; streak: number; counted: string[] }
const KEY = "keel.cafe.score", KEPT = 200, HELPER = 10, CHECKS = 50, JOB = 25, LEVEL = 50;
const NONE: Score = { points: 0, streak: 0, counted: [] };

const stateOf = (job: Job, id: string) => job.stages.find((stage) => stage.id === id)?.state;
/** A job is won when its agent finished, nothing failed, and any checks passed. */
const won = (job: Job) => stateOf(job, "main") === "done" && job.state === "done" && ["done", "none"].includes(stateOf(job, "checks") ?? "") && !job.stages.some((stage) => stage.state === "failed");
/** Turns are numbered afresh in every conversation, so a job is known by when it started. */
const jobKey = (job: Job) => job.startedAt ?? job.turn;
/** What went well between two looks at the same job; with no look before, everything in it that did. */
export function winsOf(before: Job | undefined, now: Job): Win[] {
  const wins = now.stages.filter((stage) => stage.state === "done" && (!before || stateOf(before, stage.id) !== "done")).flatMap((stage): Win[] =>
    stage.kind === "helper" ? [{ key: `${jobKey(now)}:${stage.id}`, who: stage.id, points: HELPER, text: `${stage.role} finished` }]
      : stage.kind === "checks" ? [{ key: `${jobKey(now)}:checks`, who: "checks", points: CHECKS, text: "Checks passed" }] : []);
  return won(now) && !(before && won(before)) ? [...wins, { key: `${jobKey(now)}:job`, who: "main", points: JOB, text: "Job done", party: true }] : wins;
}
/** Adds what has not been counted yet; checks that fail end the run of passes. */
export function tally(score: Score, wins: Win[], failed = false): Score {
  const fresh = wins.filter((win) => !score.counted.includes(win.key));
  return { points: score.points + fresh.reduce((sum, win) => sum + win.points, 0), streak: failed ? 0 : score.streak + fresh.filter((win) => win.who === "checks").length, counted: [...score.counted, ...fresh.map((win) => win.key)].slice(-KEPT) };
}
export const checksFailed = (before: Job | undefined, now: Job) => !!before && stateOf(now, "checks") === "failed" && stateOf(before, "checks") !== "failed";
/** Each level takes a little more than the last. */
export function levelOf(points: number): { level: number; into: number; size: number } {
  let level = 1, from = 0; while (points >= from + 2 * LEVEL * level) { from += 2 * LEVEL * level; level++; }
  return { level, into: points - from, size: 2 * LEVEL * level };
}
export function readScore(): Score {
  try { const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Score> | null; return kept && Number.isFinite(kept.points) && Number.isFinite(kept.streak) && Array.isArray(kept.counted) ? kept as Score : NONE; } catch { return NONE; }
}
export const keepScore = (score: Score) => { try { localStorage.setItem(KEY, JSON.stringify(score)); } catch { /* Full or refused: the score lasts until the window closes. */ } };
