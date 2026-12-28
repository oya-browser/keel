// A job shows only what happened, for every agent, and never calls an unknown ending done.
import { expect, it } from "vitest";
import { shallow } from "zustand/shallow";
import { applyFrames, type Turn, type Usage } from "../reduce";
import type { Agent, Lane } from "../store";
import { childScope, type Invocation } from "../subagents";
import { helpersOf, jobFacts, jobOf } from "./model";

const START = "2026-12-28T10:00:00.900Z";
const usage: Usage = { context: 1, input: 10, output: 20, cache_read: 30, cache_write: 40, cost: 1.5 };
const turn = (over: Partial<Turn> = {}): Turn => ({ ...applyFrames({ turns: [] }, [{ op: "open", turn: "t", prompt: "Fix checkout" }]).turns[0], startedAt: START, ...over });
const child = (id: string, over: Partial<Invocation> = {}): Invocation => ({ id, member: "reviewer", status: "done", output: "available", started: "2026-12-28T10:00:05Z", finished: "2026-12-28T10:01:05Z", ...over });
function lane(t: Turn | undefined, children: Invocation[] = [], over: Partial<Lane> = {}, state = {}): Lane {
  const base: Lane = { id: "l", project: "/p", title: "l", agent: "claude", session: "s", known: true, isolated: false, jobs: [], queued: [], conv: { turns: t ? [t] : [] }, running: true, loaded: true, pending: [], ...over };
  return { ...base, subagents: { scope: childScope(base), connected: true, truncated: false, invocations: children, ...state } };
}
const job = (l: Lane, offline = false) => jobOf(jobFacts(l, offline)!);
const states = (l: Lane, offline = false) => job(l, offline).stages.map((stage) => `${stage.id}:${stage.state}`);
const call = { id: "toolu_1", tool: "Task", subject: "", writes: [], state: "ok" as const };

it("a lane with no turn has no job, and a new one shows only the agent that has it", () => {
  expect(jobFacts(lane(undefined), false)).toBeUndefined();
  expect(job(lane(turn()))).toMatchObject({ state: "working", ask: "Fix checkout", stages: [{ kind: "main", role: "Claude", viking: "Smith", state: "working" }] });
});
it("Claude's helpers are placed by the call that started them, with or without a time", () => {
  const l = lane(turn({ calls: { toolu_1: call } }), [child("claude:toolu_1", { started: null, finished: null }), child("claude:toolu_older")]);
  expect(helpersOf(l, l.conv.turns[0]).map((c) => c.id)).toEqual(["claude:toolu_1"]);
  const [, helper] = job(l).stages;
  expect(helper).toMatchObject({ role: "Review", viking: "Skald", state: "done" });
  expect(helper.ms).toBeUndefined(); expect(helper.since).toBeUndefined();
});
it.each<Agent>(["codex", "antigravity", "opencode"])("%s helpers are placed by when they started, to the second, and left out without a time", (agent) => {
  const l = lane(turn(), [child("before", { started: "2026-12-28T09:59:59Z" }), child("same-second", { started: "2026-12-28T10:00:00Z" }), child("untimed", { started: null })], { agent });
  expect(helpersOf(l, l.conv.turns[0]).map((c) => c.id)).toEqual(["same-second"]);
});
it("repeats of one member are one stage that follows the live run", () => {
  const l = lane(turn(), [child("one"), child("two", { status: "working", started: "2026-12-28T10:02:00Z", finished: null })], { agent: "codex" });
  expect(states(l)).toEqual(["main:steady", "helper:reviewer:working"]);
  expect(job(l).stages[1]).toMatchObject({ runs: 2, invocation: "two" });
});
it("every ending leaves working, and an ending it cannot name is never done", () => {
  for (const [closed, state] of [["done", "done"], ["stopped", "stopped"], ["interrupted", "stopped"], ["failed", "failed"], ["something-new", "unknown"]]) expect(job(lane(turn({ closed }), [], { running: false })).state).toBe(state);
  expect(job(lane(turn(), [], { running: false })).state).toBe("unknown");
  expect(job(lane(turn({ closed: "done" }), [child("x", { status: "unknown" })], { agent: "codex", running: false })).stages[1]).toMatchObject({ state: "unknown", label: "Status unknown" });
});
it("a lost connection stops every clock and claims no work", () => {
  const working = child("x", { status: "working", finished: null });
  for (const l of [lane(turn({ gate: { status: "running" } }), [working], { agent: "codex", disconnected: true })]) {
    expect(states(l)).toEqual(["main:reconnecting", "helper:reviewer:reconnecting", "checks:reconnecting"]);
    expect(job(l).stages.every((stage) => stage.since === undefined)).toBe(true); expect(job(l).state).toBe("reconnecting");
  }
  expect(states(lane(turn(), [], {}), true)).toEqual(["main:reconnecting"]);
});
it("a request waiting on the person is the job's state", () => {
  const l = lane(turn(), [], { pending: [{ id: "p", lane: "l", session_id: "s", tool: "Bash", command: "", input: {}, rules: [] }] });
  expect(job(l)).toMatchObject({ state: "waiting", stages: [{ label: "Waiting for you" }] });
});
it("checks and saving are said only once they are known", () => {
  const ended = (over: Partial<Turn>) => job(lane(turn({ closed: "done", ended: true, ...over }), [], { running: false })).stages.slice(1).map((stage) => stage.label);
  expect(job(lane(turn({ closed: "done" }), [], { running: false })).stages).toHaveLength(1);
  expect(ended({})).toEqual(["No checks ran"]);
  expect(ended({ gate: { status: "passed" }, commit: "abc" })).toEqual(["Checks passed", "Saved"]);
  expect(ended({ gate: { status: "failed" }, shared: "Checks failed" })).toEqual(["Checks failed", "Not saved"]);
  expect(ended({ gate: { status: "constructor" } })).toEqual(["Check result unavailable"]);
  expect(job(lane(turn({ closed: "done", gate: { status: "running" } }), [], { running: false })).state).toBe("working");
});
it("a pull request belongs to the job only when it holds this job's commit", () => {
  const with_ = (head: string) => states(lane(turn({ closed: "done", ended: true, commit: "abc" }), [], { running: false, git: { is_repo: true, branch: "b", changes: [], pr: { url: "https://github.com/o/r/pull/1", head } } }));
  expect(with_("abc")).toContain("pr:done"); expect(with_("older")).not.toContain("pr:done");
});
it("figures that would not be this job's own are left out", () => {
  const figures = (agent: Agent) => { const { tokens, cost } = job(lane(turn({ usage }), [], { agent })); return { tokens, cost }; };
  expect(figures("claude")).toEqual({ tokens: { input: 80, output: 20 }, cost: undefined });
  expect(figures("codex")).toEqual({ tokens: undefined, cost: undefined });
  expect(figures("opencode")).toEqual({ tokens: { input: 80, output: 20 }, cost: 1.5 });
});
it("says helpers may be missing only when this turn alone could have filled the history", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => child(`c${i}`));
  expect(job(lane(turn(), many(64), { agent: "codex" }, { truncated: true })).cut).toBe(true);
  expect(job(lane(turn(), many(3), { agent: "codex" }, { truncated: true })).cut).toBe(false);
});
it("streamed text changes nothing the strip reads", () => {
  const l = lane(turn(), [child("claude:x")]), before = jobFacts(l, false);
  const conv = applyFrames(l.conv, [{ op: "text", turn: "t", step: "b", kind: "say", append: "Hello" }]);
  expect(conv.turns[0]).not.toBe(l.conv.turns[0]);
  expect(shallow(before, jobFacts({ ...l, conv }, false))).toBe(true);
});
