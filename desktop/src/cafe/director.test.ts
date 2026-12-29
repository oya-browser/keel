// People move because something happened, once, and the newest state is always the one shown.
import { expect, it } from "vitest";
import { bubbleAt, direct, doing, moving, speak, type Direction } from "./director";
import { SEATS, sceneOf, type Scene } from "./places";
import type { Job, Stage } from "../jobs";

const stage = (id: string, over: Partial<Stage> = {}): Stage => ({ id: `helper:${id}`, kind: "helper", role: id, runs: 1, state: "working", label: "Working", ...over });
const job = (helpers: Stage[], turn = "t"): Job => ({ turn, ask: "x", state: "working", cut: false, stages: [{ id: "main", kind: "main", role: "Codex", runs: 1, state: "working", label: "Working" }, ...helpers] });
const scene = (helpers: Stage[], before?: Scene, turn?: string) => sceneOf(job(helpers, turn), before);
const start = direct(undefined, scene([]), 0);
const at = (d: Direction, i: number, now: number) => doing(d.actors[i], now).kind;

it("opening the café replays nothing", () => {
  const d = direct(undefined, scene([stage("Design"), stage("Review", { state: "done" })]), 100);
  expect(d.actors.map((actor) => actor.steps)).toEqual([[], []]); expect(moving(d, 100)).toBe(false);
});
it("a new helper walks in, talks with the lead and goes to its place", () => {
  const d = direct(start, scene([stage("Design")]), 1000), [walk, meet, back] = d.actors[0].steps;
  expect([walk.kind, meet.kind, back.kind]).toEqual(["walk", "meet", "walk"]);
  expect(at(d, 0, walk.start)).toBe("walk"); expect(at(d, 0, meet.start)).toBe("meet"); expect(at(d, 0, back.end)).toBe("seat");
});
it("the lead says what it asked for, only when that is known", () => {
  const d = direct(start, scene([stage("Design")]), 0, { asked: { "helper:Design": "Draw the page" } }), meet = d.actors[0].steps[1];
  expect(bubbleAt(d, meet.start)).toMatchObject({ who: "main", text: "Draw the page" });
  expect(direct(start, scene([stage("Design")]), 0).bubbles).toEqual([]);
});
it("one conversation at a time beside the lead, and nobody sets off in step", () => {
  const d = direct(start, scene([stage("Design"), stage("Plan")]), 0), [a, b] = d.actors.map((actor) => actor.steps);
  expect(b[1].start).toBeGreaterThanOrEqual(a[1].end); expect(Math.abs(b[0].start - a[0].start)).toBeGreaterThanOrEqual(400);
  expect(doing(d.actors[1], 0).kind).toBe("away");
});
it("finishing walks over to report once, and failing stays put", () => {
  const working = scene([stage("Design"), stage("Review")]), d = direct(undefined, working, 0);
  const ended = scene([stage("Design", { state: "done" }), stage("Review", { state: "failed" })], working), next = direct(d, ended, 10);
  expect(next.actors.map((actor) => actor.steps.length)).toEqual([3, 0]);
  expect(direct(next, ended, 20).actors[0].steps).toEqual(next.actors[0].steps);
});
it("words arriving mid-report hold the conversation; late ones are said from the seat", () => {
  const working = scene([stage("Design")]), d = direct(direct(undefined, working, 0), scene([stage("Design", { state: "done" })], working), 0), meet = d.actors[0].steps[1];
  const said = speak(d, "helper:Design", "Done, with a long explanation.", 10), [, held, back] = said.actors[0].steps;
  expect(held.end).toBeGreaterThan(meet.end); expect(back.start).toBe(held.end); expect(bubbleAt(said, held.start)?.name).toBe("Design");
  const late = speak(d, "helper:Design", "Late", 1e6);
  expect(bubbleAt(late, 1e6)?.text).toBe("Late"); expect(late.actors[0].steps).toEqual(d.actors[0].steps);
});
it("a long report never keeps the spot from whoever is next", () => {
  const working = scene([stage("Review"), stage("QA")]), one = direct(direct(undefined, working, 0), scene([stage("Review", { state: "done" }), stage("QA")], working), 0);
  const both = direct(one, scene([stage("Review", { state: "done" }), stage("QA", { state: "done" })], working), 1000);
  const said = speak(speak(both, "helper:Review", "x".repeat(130), 1100), "helper:QA", "y".repeat(130), 1200), [a, b] = said.actors.map((actor) => actor.steps.find((step) => step.kind === "meet")!);
  expect(b.start).toBeGreaterThanOrEqual(a.end); expect(said.bubbles[1].start).toBeGreaterThanOrEqual(said.bubbles[0].end);
});
it("two requests given at once are said one after the other", () => {
  const d = direct(start, scene([stage("Design"), stage("Review")]), 0, { asked: { "helper:Design": "Draw it", "helper:Review": "Review the limits" } });
  expect(d.bubbles[1].start).toBeGreaterThanOrEqual(d.bubbles[0].end);
});
it("stillness keeps words being read, and a new turn does not", () => {
  const d = speak(direct(undefined, scene([stage("Design")]), 0), "helper:Design", "Done", 10);
  expect(direct(d, d.scene, 20, { still: true }).bubbles).toHaveLength(1); expect(direct(d, scene([], undefined, "u"), 20).bubbles).toEqual([]);
});
it("a sixth person on the move is simply in place", () => {
  const d = direct(start, scene(["a", "b", "c", "d", "e", "f"].map((id) => stage(id))), 0);
  expect(d.actors.map((actor) => actor.steps.length)).toEqual([3, 3, 3, 3, 3, 0]);
});
it("a new turn, or stillness asked for, clears the walks", () => {
  const d = direct(start, scene([stage("Design")]), 0);
  expect(direct(d, scene([stage("Design")], undefined, "u"), 5).actors[0].steps).toEqual([]);
  expect(direct(d, d.scene, 5, { still: true }).actors[0].steps).toEqual([]);
});

it("people keep their places, and usual ones are found where they were", () => {
  const first = scene([stage("Review"), stage("odd")]);
  expect(first.people.map((person) => person.seat)).toEqual([1, 0]);
  expect(scene([stage("Design"), stage("Review"), stage("odd")], first).people.map((person) => [person.id, person.seat])).toEqual([["helper:Design", 2], ["helper:Review", 1], ["helper:odd", 0]]);
});
it("a full room gives a finished helper's place to a working one and counts the rest", () => {
  const helpers = Array.from({ length: SEATS.length }, (_, i) => stage(`h${i}`, i ? {} : { state: "done" })), full = scene(helpers);
  const next = scene([...helpers, stage("new"), stage("late")], full);
  expect(next.people.some((person) => person.id === "helper:h0")).toBe(false); expect(next.people.some((person) => person.id === "helper:new")).toBe(true);
  expect(new Set(next.people.map((person) => person.seat)).size).toBe(SEATS.length); expect(next.more).toBe(2);
});
it("no job is an empty room", () => { expect(sceneOf(undefined)).toMatchObject({ people: [], orders: [], more: 0 }); });
