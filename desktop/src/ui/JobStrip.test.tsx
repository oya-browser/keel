// The strip as a person and a screen reader meet it.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Lane } from "../store";
import { applyFrames, type Turn } from "../reduce";
import { childScope, type Invocation } from "../subagents";
interface State { order: string[]; projects: Record<string, { name: string; lanes: string[] }>; lanes: Record<string, Lane> }
const fake = vi.hoisted(() => ({ state: {} as State }));
vi.mock("../store", () => ({ useStore: Object.assign((select: (state: State) => unknown) => select(fake.state), { getState: () => fake.state }) }));
import { JobStrip } from "./JobStrip";

const turn = (over: Partial<Turn> = {}): Turn => ({ ...applyFrames({ turns: [] }, [{ op: "open", turn: "t", prompt: "Limit sign-in attempts" }]).turns[0], startedAt: "2026-12-28T10:00:00Z", ...over });
const run = (id: string, member: string, status: Invocation["status"] = "done"): Invocation => ({ id, member, status, output: "available", started: "2026-12-28T10:00:01Z", finished: status === "done" ? "2026-12-28T10:01:13Z" : null });
function show(t?: Turn, children: Invocation[] = [], over: Partial<Lane> = {}) {
  const lane: Lane = { id: "l", project: "/p", title: "l", agent: "codex", session: "s", known: true, isolated: false, jobs: [], queued: [], conv: { turns: t ? [t] : [] }, running: true, loaded: true, pending: [], ...over };
  fake.state = { order: ["/p"], projects: { "/p": { name: "P", lanes: ["l"] } }, lanes: { l: { ...lane, subagents: { scope: childScope(lane), connected: true, truncated: false, invocations: children } } } };
  return renderToStaticMarkup(<JobStrip lane="l" showAttention={() => {}} activate={() => {}} />);
}
beforeEach(() => { fake.state = { order: [], projects: {}, lanes: {} }; });

it("is absent until the lane has a job", () => { expect(show()).toBe(""); });
it("says who has the job, plain role first, with one tab stop for the row", () => {
  const html = show(turn(), [run("a", "pm"), run("b", "reviewer"), run("c", "reviewer", "working")]);
  expect(html).toContain("Limit sign-in attempts"); expect(html).toContain("Review ×2");
  expect(html).toContain('aria-label="Review, Skald, run 2, working"'); expect(html).toContain('aria-label="Scope, Jarl, done"'); expect(html).toContain("1m 12s");
  expect(html.match(/tabindex="0"/g)).toHaveLength(1); expect(html).toContain('role="toolbar"');
  expect(html).toContain("All jobs"); expect(html).not.toContain("$");
});
it("counts what waits on the person in its chip", () => {
  const html = show(turn(), [], { pending: [{ id: "p", lane: "l", session_id: "s", tool: "Bash", command: "", input: {}, rules: [] }] });
  expect(html).toContain("1 needs you"); expect(html).toContain("Waiting for you");
});
it("folds the oldest stages once there are too many to read", () => {
  const html = show(turn(), Array.from({ length: 14 }, (_, i) => run(`r${i}`, `helper-${i}`)));
  expect(html.match(/data-stage=/g)).toHaveLength(12); expect(html).toContain("+3");
});
it("keeps a state on its own stage, so a waiting or lost job does not recolour the finished ones", () => {
  // The bar colours match any bar inside an `is-*` element: the strip itself must not be one.
  const html = show(turn(), [run("a", "pm")], { pending: [{ id: "p", lane: "l", session_id: "s", tool: "Bash", command: "", input: {}, rules: [] }] });
  expect(html).toContain('<section class="job-strip"'); expect(html).toContain('class="job-stage is-waiting"'); expect(html).toContain('class="job-stage is-done"');
});
