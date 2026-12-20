// Journal verdicts, including explicit no-check records and the runner's precise timeout suffix.
import { expect, test } from "vitest";
import { applyFrames } from "../../../desktop/src/reduce";
import { outcome } from "../src/turn-outcome";

const [turn] = applyFrames({ turns: [] }, [{ op: "open", turn: "one", prompt: "test" },
  { op: "close", turn: "one", reason: "done" }]).turns;

test.each([
  ["failed", "Checks failed"], ["running", "Checking your changes"], ["passed", "Checks passed"],
  ["aborted", "Checks stopped"], ["none", "Done"], ["unavailable", "Check result unavailable"],
  ["unknown", "Check result unavailable"],
])("a completed turn presents a %s verdict accurately", (status, label) => {
  expect(outcome({ ...turn, gate: { status } })).toBe(label);
});

test("only the runner's timeout suffix distinguishes timeout from cancellation", () => {
  const gate = { status: "aborted", command: "test (stopped: ran past the 45-second ceiling)" };
  expect(outcome({ ...turn, gate })).toBe("Checks timed out");
  expect(outcome({ ...turn, gate: { ...gate, command: gate.command + " more" } })).toBe("Checks stopped");
});

test("a successful check cannot obscure a stopped or failed turn", () => {
  const gate = { status: "passed" };
  expect(outcome({ ...turn, gate, closed: "interrupted" })).toBe("Stopped");
  expect(outcome({ ...turn, gate, closed: "failed" })).toBe("Failed");
});
