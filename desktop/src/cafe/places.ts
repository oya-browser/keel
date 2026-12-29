// Where everyone in the café is: eight places for helpers, one for each member of the usual team, kept for as long as their turn lasts.
import type { Job, Stage, StageState } from "../jobs";
import { BOARD_ROWS } from "./constants";

/** Metres on the floor: x to the right, z towards the viewer. */
export interface Point { x: number; z: number }
/** `via` is the way there from the spot beside the lead (`meet`), round the furniture. */
export interface Seat extends Point { face: number; sits: boolean; meet: 0 | 1; via: Point[] }
export const LEAD = { x: -0.55, z: -1.42, face: 0 };
export const DOOR: Point = { x: -6.3, z: 1.5 };
/** Either side of the lead's table, with the way in from the door. */
export const MEETS: (Point & { via: Point[] })[] = [
  { x: 0.75, z: -1.2, via: [{ x: -3, z: 1.2 }, { x: -0.2, z: 0.45 }, { x: 0.75, z: -0.1 }] },
  { x: -1.8, z: -1.2, via: [{ x: -4, z: 1.3 }, { x: -2.2, z: 0.4 }] },
];
export const SEATS: Seat[] = [
  { x: 2.35, z: -1.2, face: 0, sits: false, meet: 0, via: [{ x: 1.5, z: -1.35 }] },
  { x: -2.86, z: -1.5, face: -0.75, sits: true, meet: 1, via: [{ x: -2.25, z: -0.6 }] },
  { x: -4.72, z: -1.42, face: 0.5, sits: true, meet: 1, via: [{ x: -2.4, z: 0 }, { x: -3.6, z: 0.45 }, { x: -4.8, z: 0.2 }] },
  { x: 4.35, z: -1.2, face: 0, sits: false, meet: 0, via: [{ x: 1.5, z: -1.6 }, { x: 3.4, z: -1.6 }] },
  { x: -1.75, z: -3.4, face: 0.15, sits: false, meet: 1, via: [{ x: -1.35, z: -2.1 }, { x: -1.05, z: -3 }] },
  { x: -3.98, z: -1.82, face: 0.5, sits: true, meet: 1, via: [{ x: -2.3, z: -0.5 }, { x: -3.2, z: -1.1 }] },
  { x: 6.3, z: -1.2, face: 0, sits: false, meet: 0, via: [{ x: 1.5, z: -1.6 }, { x: 5.4, z: -1.6 }] },
  { x: -6.52, z: -1.75, face: 0.1, sits: true, meet: 1, via: [{ x: -2.4, z: 0 }, { x: -5.6, z: 0.6 }, { x: -6.2, z: -0.5 }] },
];
/** A role takes the same place each time when it is free, so people are found where they were. */
const USUAL: Record<string, number> = { Design: 0, Review: 1, Scope: 2, Plan: 3, Security: 4, QA: 5, Reliability: 6, Browser: 7 };

export interface Person { id: string; seat: number; role: string; runs: number; state: StageState; label: string; activity?: string; invocation?: string }
export interface Order { name: string; label: string; state: StageState }
/** `more` is how many helpers had no place; the job strip lists every one of them. */
export interface Scene { turn: string; lead?: Stage; people: Person[]; checks?: Stage; orders: Order[]; more: number; /** How every stage stands, in order. */ states: StageState[] }

const live = (state: StageState) => state === "working" || state === "waiting" || state === "reconnecting";
const nameOf = (stage: Stage) => stage.runs > 1 ? `${stage.role} ×${stage.runs}` : stage.role;

/** People keep their places; when none is left, someone working takes one from someone who has finished. */
function seated(helpers: Stage[], before: Person[]): Map<string, number> {
  const seats = new Map<string, number>(), taken = () => new Set(seats.values());
  for (const helper of helpers) { const kept = before.find((person) => person.id === helper.id); if (kept) seats.set(helper.id, kept.seat); }
  for (const helper of helpers) {
    if (seats.has(helper.id)) continue;
    const used = taken(), usual = Object.hasOwn(USUAL, helper.role) ? USUAL[helper.role] : -1;
    let seat = usual >= 0 && !used.has(usual) ? usual : SEATS.findIndex((_, index) => !used.has(index));
    if (seat < 0 && live(helper.state)) {
      const done = helpers.find((other) => seats.has(other.id) && !live(other.state));
      if (done) { seat = seats.get(done.id)!; seats.delete(done.id); }
    }
    if (seat >= 0) seats.set(helper.id, seat);
  }
  return seats;
}

/** The job as a room. Pure, so the same job always seats the same people. */
export function sceneOf(job?: Job, before?: Scene): Scene {
  if (!job) return { turn: "", people: [], orders: [], more: 0, states: [] };
  const helpers = job.stages.filter((stage) => stage.kind === "helper");
  const seats = seated(helpers, before?.turn === job.turn ? before.people : []);
  return {
    turn: job.turn, lead: job.stages.find((stage) => stage.kind === "main"), checks: job.stages.find((stage) => stage.kind === "checks"),
    people: helpers.filter((stage) => seats.has(stage.id)).map((stage) => ({ id: stage.id, seat: seats.get(stage.id)!, role: stage.role, runs: stage.runs, state: stage.state, label: stage.label, activity: stage.activity, invocation: stage.invocation })),
    orders: job.stages.slice(1).slice(-BOARD_ROWS).map((stage) => ({ name: nameOf(stage), label: stage.label, state: stage.state })),
    more: helpers.length - seats.size, states: job.stages.map((stage) => stage.state),
  };
}
