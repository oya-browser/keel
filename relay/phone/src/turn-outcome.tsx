// Show the checks separately from agent completion, without guessing a verdict from tool calls.
import { useState } from "preact/hooks";
import type { Gate, Turn } from "../../../desktop/src/reduce";
import { Icon, Spinner } from "./icons";

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MAX_PROBLEMS = 30;
const MAX_REPAIR_CHARS = 4000;
const TIMEOUT = / \(stopped: ran past the \d+-second ceiling\)$/;

/** A failed or interrupted turn cannot inherit a green outcome from the absence of checks. */
export function outcome(turn: Turn) {
  const gate = turn.gate;
  if (gate?.status === "failed") return "Checks failed";
  if (gate?.status === "running") return "Checking your changes";
  if (turn.closed === "failed") return "Failed";
  if (gate?.status === "unavailable") return "Check result unavailable";
  if (gate?.status === "aborted") return TIMEOUT.test(gate.command ?? "") ? "Checks timed out" : "Checks stopped";
  if (turn.closed === "stopped" || turn.closed === "interrupted") return "Stopped";
  if (turn.failures.some((f) => !f.history) && !gate) return "Failed";
  if (turn.closed !== "done" && turn.closed !== "superseded") return turn.closed;
  if (!gate || gate.status === "none") return "Done";
  return gate.status === "passed" ? "Checks passed" : "Check result unavailable";
}

function duration(ms: number) {
  const s = Math.round(ms / MS_PER_SECOND);
  return s < SECONDS_PER_MINUTE ? `${s}s` : `${Math.floor(s / SECONDS_PER_MINUTE)}m ${s % SECONDS_PER_MINUTE}s`;
}

function problems(gate: Gate) {
  return (gate.problems ?? []).map(({ file, line, message }) =>
    `${file ?? ""}${line ? ":" + line : ""} ${message ?? ""}`.trim()).filter(Boolean);
}

function Broken({ gate, draft }: { gate: Gate; draft?(text: string): void }) {
  const [open, toggle] = useState(false);
  const rows = problems(gate);
  const fix = () => {
    const details = rows.slice(0, MAX_PROBLEMS).join("\n").slice(0, MAX_REPAIR_CHARS);
    draft?.("Fix the failing project checks and run them again." + (details ? "\n\n" + details : ""));
  };
  return <div class="check-problems">
    {rows.length > 0 && <button class="link" aria-expanded={open} onClick={() => toggle(!open)}>
      <Icon name={open ? "up" : "forward"} size={14} />Problems ({rows.length})
    </button>}
    {draft && <button class="link" onClick={fix}>Fix it</button>}
    {open && <ul>{rows.map((text, index) => <li key={index}>{text}</li>)}</ul>}
  </div>;
}

/** Show paths as recorded by the journal. The phone cannot resolve absolute checkout aliases. */
function fileSummary(files: string[]) {
  const paths = [...new Set(files)];
  if (!paths.length) return "";
  const absolute = paths.filter((path) => /^(?:\/|[A-Za-z]:[\\/])/.test(path)).length;
  if (absolute && absolute < paths.length) return "Files changed";
  return paths.length === 1 ? "1 file changed" : `${paths.length} files changed`;
}

/** Opens the existing Changes view or drafts a correction, never submitting on behalf of a reader. */
export function TurnOutcome({ turn, changes, draft }: { turn: Turn; changes?(): void; draft?(text: string): void }) {
  if (!turn.closed && turn.gate?.status !== "running" && turn.gate?.status !== "failed") return null;
  const text = outcome(turn);
  const checking = text === "Checking your changes";
  const failed = text === "Checks failed" || text === "Failed";
  const ok = text === "Done" || text === "Checks passed";
  const files = turn.closed && fileSummary(turn.files);
  const ms = turn.ms ?? turn.usage?.ms;
  return <div class="turn-end">
    <strong role="status" class={failed ? "failed" : ok ? "passed" : ""}>
      {checking ? <Spinner size={16} /> : <Icon name={failed ? "close" : ok ? "check" : "pause"} size={16} />}
      {text}
    </strong>
    {!checking && ms !== undefined && <span>{duration(ms)}</span>}
    {files && <span>{files}</span>}
    {files && changes && <button class="link" onClick={changes}>See changes <Icon name="forward" size={14} /></button>}
    {checking && turn.gate?.command && <code>{turn.gate.command}</code>}
    {turn.gate?.status === "failed" && <Broken gate={turn.gate} draft={draft} />}
  </div>;
}
