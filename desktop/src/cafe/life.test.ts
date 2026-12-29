// Free time is for people who are free, and everyone ends up back at their place.
import { expect, it } from "vitest";
import { celebrate, enliven, partying } from "./life";
import { direct, doing, type Direction } from "./director";
import { SEATS, sceneOf } from "./places";
import type { Stage } from "../jobs";

const room = (states: Stage["state"][]): Direction => direct(undefined, sceneOf({ turn: "t", ask: "x", state: "done", cut: false, stages: [{ id: "main", kind: "main", role: "Codex", runs: 1, state: "done", label: "Done" }, ...states.map((state, i): Stage => ({ id: `h${i}`, kind: "helper", role: `h${i}`, runs: 1, state, label: state }))] }), 0);
const picks = (...values: number[]) => () => values.shift() ?? 0;

it("nobody at work or waiting is sent off", () => {
  const busy = room(["working", "waiting"]);
  expect(enliven(busy, 0, () => 0)).toBe(busy); expect(celebrate(busy, 0).actors.every((actor) => !actor.steps.length)).toBe(true);
});
it("two people meet at the same moment, facing each other", () => {
  const d = enliven(room(["done", "done"]), 0, picks(0, 0, 0)), [a, b] = d.actors.map((actor) => actor.steps.filter((step) => step.kind === "pause"));
  expect(a[1].start).toBe(b[1].start); expect([a[1].pose, b[1].pose]).toEqual(["talk", "listen"]); expect(a[1].face).toBe(-b[1].face);
});
it("every outing from every place comes back to it", () => {
  for (const what of [0, 0.6, 0.8, 0.9, 0.99]) for (let who = 0; who < SEATS.length; who++) {
    const d = enliven(room(SEATS.map(() => "done")), 0, picks((who + 0.5) / SEATS.length, 0, what));
    for (const actor of d.actors) { const end = actor.steps.at(-1); if (end?.kind === "walk") expect(end.path.at(-1)).toMatchObject({ x: SEATS[actor.person.seat].x, z: SEATS[actor.person.seat].z }); expect(doing(actor, 1e6).kind).toBe("seat"); }
  }
});
it("a party gets everyone free on their feet, and ends", () => {
  const d = celebrate(room(["done", "working", "done"]), 0);
  expect(d.actors.map((actor) => actor.steps.length > 0)).toEqual([true, false, true]); expect([partying(d, 1), partying(d, 1e6)]).toEqual([true, false]);
});
