// What the café calls the people in it, which must be what the job strip calls them.
import { expect, it, vi } from "vitest";
vi.mock("../store", () => ({ useStore: { getState: () => ({}) } }));
vi.mock("../cafe/engine", () => ({ Engine: class {} }));
import { sceneOf } from "../cafe/places";
import { jobOf, type JobFacts } from "../jobs";
import { namesOf } from "./Cafe";

const facts = (over: Partial<JobFacts>): JobFacts => ({ turn: "t", prompt: "x", agent: "antigravity", running: true, waiting: false, offline: false, connected: true, truncated: false, mine: "a\nb\nc", ...over } as JobFacts);
const run = (id: string, member: string, status: "working" | "done") => ({ id, member, status, output: "available" as const, activity: "Reading the whole of src/routes/sign-in/limits.ts carefully", started: "2026-12-28T10:00:01Z" });

it("names everyone by role, counts repeats and shortens what they are doing", () => {
  const names = namesOf(sceneOf(jobOf(facts({ children: [run("a", "reviewer", "done"), run("b", "reviewer", "working"), run("c", "pm", "done")] }))));
  expect(names.map((name) => [name.name, name.label])).toEqual([["Antigravity", "Waiting for a helper"], ["Review ×2", "Working"], ["Scope", "Done"]]);
  expect(names[1].activity!.length).toBeLessThanOrEqual(40); expect(names[2].activity).toBeUndefined();
});
it("names the one behind the counter only when checks ran, and an empty café has nobody to name", () => {
  expect(namesOf(sceneOf(jobOf(facts({ gate: { status: "running" } })))).at(-1)).toMatchObject({ id: "checks", label: "Checking" });
  expect(namesOf(sceneOf(undefined))).toEqual([]);
});
