// Normalized provider calls stay in their original order across live updates and saved turns.
import { expect, it } from "vitest";
import { applyFrames } from "./reduce";
import { runSummary, toolRuns, visibleSteps } from "./tool-runs";

const call = (id: string, parent?: string) => ({ turn: "t", op: "call", tool: "Bash", id, subject: id, parent });
const result = (id: string, state: string) => ({ turn: "t", op: "result", id, state });
const start = { turn: "t", op: "open", prompt: "Review" };

it.each(["think", "say", "notice", "you"])("only visible %s blocks break a run", (kind) => {
  const [turn] = applyFrames({ turns: [] }, [
    start, call("a"), call("child", "a"),
    { turn: "t", op: "text", step: "hidden", kind: "think", append: " " },
    call("b"), { turn: "t", op: "text", step: "message", kind, append: "Visible" }, call("c"),
  ]).turns;
  expect(toolRuns(visibleSteps(turn))).toEqual([["a", "b"], "b:message", ["c"]]);
  expect(turn.children.a).toEqual(["child"]);
});

it("counts top-level outcomes and falls back to the latest remaining running target", () => {
  const ids = ["a", "b", "c", "d"];
  const live = applyFrames({ turns: [] }, [
    start, ...ids.map((id) => call(id)), call("child", "a"), result("child", "failed"),
    result("b", "failed"), result("c", "interrupted"),
  ]);
  expect(runSummary(ids, live.turns[0].calls)).toEqual({
    state: "running", target: "d", counts: { ok: 0, running: 2, failed: 1, interrupted: 1 },
  });
  const done = applyFrames(live, [result("d", "ok")]);
  expect(runSummary(ids, done.turns[0].calls).target).toBe("a");
  const stopped = applyFrames(done, [{ turn: "t", op: "close", reason: "interrupted" }]);
  expect(runSummary(ids, stopped.turns[0].calls)).toMatchObject({ state: "failed", target: "", counts: { interrupted: 2 } });
});

it("keeps an MCP identifier available without repeating the action in the live preview", () => {
  const [turn] = applyFrames({ turns: [] }, [start, call("a"), { ...call("memory"), tool: "mcp__keel__task_memory", subject: "task_memory" }]).turns;
  expect(runSummary(["a", "memory"], turn.calls).target).toBe("Keel Memory");
  expect(turn.calls.memory.tool).toBe("mcp__keel__task_memory");
});
