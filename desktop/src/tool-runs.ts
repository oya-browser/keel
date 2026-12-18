// Both chat views group the same ordered steps without changing the saved conversation.
import { MAX_ACTIVITY_PREVIEW } from "./chat-constants";
import { mcpDisplay } from "./mcp-display";
import type { Call, CallState, Turn } from "./reduce";

/** Reserve an edit row even before its arguments finish streaming. */
export function fileCall(call?: Call): boolean {
  return !!call && (["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(call.tool) || !!call.writes?.length);
}

/** Include the edit marker in the virtual list's cached shape. Child calls stay with their parent. */
export function visibleSteps(turn: Turn): string[] {
  const steps: string[] = [];
  for (const step of turn.steps) {
    const id = step.slice(2);
    if (step.startsWith("c:")) {
      const call = turn.calls[id];
      if (call && !call.parent) steps.push(fileCall(call) ? `e:${id}` : step);
    } else if (step.startsWith("w:") || turn.blocks[id]?.text.trim()) steps.push(step);
  }
  return steps;
}

/** Each block keeps its step key. An array holds the ordered IDs of one run, even a single call. */
export function toolRuns(steps: string[]): (string | string[])[] {
  const rows: (string | string[])[] = [];
  for (const step of steps) {
    const last = rows.at(-1);
    if (!step.startsWith("c:")) rows.push(step);
    else if (Array.isArray(last)) last.push(step.slice(2));
    else rows.push([step.slice(2)]);
  }
  return rows;
}

/** Keep large scripts out of closed summaries and avoid cutting through an emoji. */
export function previewText(text: string): string {
  if (text.length <= MAX_ACTIVITY_PREVIEW) return text;
  return text.slice(0, MAX_ACTIVITY_PREVIEW).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function runningTarget(call: Call): string {
  const mcp = mcpDisplay(call.tool, call.subject);
  if (mcp) return [mcp.label, mcp.target].filter(Boolean).join(" ");
  const command = call.input?.command;
  return (call.tool === "Bash" && typeof command === "string" && command) || call.subject || call.tool;
}

/** Count only the calls in this run. A new result can retire the most recent running target. */
export function runSummary(ids: string[], calls: Turn["calls"]) {
  const counts: Record<CallState, number> = { running: 0, failed: 0, interrupted: 0, ok: 0 };
  let latest: Call | undefined;
  for (const id of ids) {
    const call = calls[id];
    if (!call) continue;
    counts[call.state]++;
    if (call.state === "running") latest = call;
  }
  const state: CallState = counts.running ? "running" : counts.failed ? "failed" : counts.interrupted ? "interrupted" : "ok";
  return { counts, state, target: latest ? previewText(runningTarget(latest)) : "" };
}
