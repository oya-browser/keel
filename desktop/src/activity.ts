// Shared display-only lane activity. Independent children do not change parent execution flags.
import { mcpDisplay } from "./mcp-display";
import type { Lane, Session } from "./store";
import { childrenOf, childActive } from "./subagents";

/** Native prompts and Keel cards share one lane's waiting treatment without duplicate badges. */
export function waiting(l: Lane): number { return l.pending.length || (l.attention ? 1 : 0); }

const VERBS: [RegExp, string][] = [
  [/^Bash$/, "Running"], [/^(Grep|Glob|WebSearch)$/, "Searching"], [/^(Read|LS|WebFetch)$/, "Reading"],
  [/^Write$/, "Writing"], [/^(Edit|MultiEdit)$/, "Editing"], [/^(Task|Agent)$/, "Agent —"],
];
const names = (agents: (string | null)[]) => agents.length > 2 ? `${agents.length} agents` : agents.map((a) => a || "an agent").join(" and ");

function backgroundMembers(lane: Lane): (string | null)[] {
  const children = childrenOf(lane);
  if (!children) return Object.values(lane.observation?.background ?? lane.conv.background ?? {});
  return children.connected ? children.invocations.filter(childActive).map((child) => child.member ?? null) : [];
}

/** Commands left running after the turn: the terminal agent's own shells, and Keel's jobs. */
function backgroundCommands(l: Lane): number {
  const jobs = l.jobsUnconfirmed ? 0 : l.jobs.filter((j) => j.lane === l.id && j.finished == null).length;
  return (l.shells ?? 0) + jobs;
}

function activeCall(tool: string, subject: string): string {
  const mcp = mcpDisplay(tool, subject);
  const verb = mcp?.label ?? VERBS.find(([re]) => re.test(tool))?.[1] ?? tool;
  return [verb, (mcp?.target ?? subject).slice(0, 60)].filter(Boolean).join(" ");
}

/** Whether a relaunch would stop something in this lane: a turn (chat or terminal), its checks,
 *  a question waiting, a background command, or a message queued behind any of them. */
export function working(l: Lane): boolean {
  return !!l.submitting || l.queued.length > 0 || !!l.shellsUnconfirmed || activity(l).tone !== "idle"
    || l.jobs.some((job) => job.lane === l.id && job.finished == null);
}

/** A shared command appears in every Jobs panel. Protect the project once on relaunch without
 *  assigning that command to each conversation. */
export function workingCount(lanes: Lane[]): number {
  const active = lanes.filter(working);
  const busy = new Set(active.map((lane) => lane.project));
  const shared = lanes.filter((lane) => !busy.has(lane.project) && lane.jobs.some((job) => !job.lane && job.finished == null));
  return active.length + new Set(shared.map((lane) => lane.project)).size;
}

/** Use current observations for visuals while keeping the parent turn's execution state intact. */
export function activity(l: Lane): { label: string; since?: string; tone: "idle" | "live" | "warn" } {
  const questions = waiting(l);
  if (questions) return { label: questions > 1 ? `paused — ${questions} questions waiting` : "waiting for you", tone: "warn" };
  const t = l.conv.turns.at(-1);
  if (t?.gate?.status === "running") return { label: `Checking — ${t.gate.command ?? "the project's checks"}`, tone: "live" };
  const running = l.observation?.running ?? l.running;
  const background = backgroundMembers(l);
  if (!running && background.length) return { label: `${names(background)} working in the background`, tone: "live" };
  const commands = backgroundCommands(l);
  if (!running && commands) return { label: commands === 1 ? "1 background command running" : `${commands} background commands running`, tone: "live" };
  if (!running) return { label: "idle", tone: "idle" };
  const call = t && !t.closed && Object.values(t.calls).reverse().find((c) => c.state === "running" && !c.parent);
  if (l.doing) return { label: l.doing, since: t?.startedAt, tone: "live" };
  if (call) return { label: activeCall(call.tool, call.subject), since: t?.startedAt, tone: "live" };
  return { label: t && !t.closed && Object.keys(t.blocks).length ? "Writing…" : "Thinking…", since: t?.startedAt, tone: "live" };
}

/** Member identities come from lifecycle metadata; unnamed children still contribute to activity. */
export function workingMembers(l: Lane, session?: Session): string[] {
  const children = childrenOf(l);
  if (children) return children.connected ? [...new Set(children.invocations.filter(childActive).map((c) => c.member).filter((name): name is string => !!name))] : [];
  if (sessionEnded(l, session)) return [];
  const names = new Set(Object.values(l.observation?.background ?? l.conv.background ?? {}).filter((a): a is string => !!a));
  if (!(l.observation?.running ?? l.running) || waiting(l)) return [...names];
  const turn = l.conv.turns.at(-1);
  if (turn?.closed) return [...names];
  for (const call of Object.values(turn?.calls ?? {})) {
    if (!/^(Agent|Task)$/.test(call.tool) || typeof call.input?.subagent_type !== "string") continue;
    if (call.state === "running" || (turn?.children[call.id] ?? []).some((id) => turn?.calls[id]?.state === "running")) names.add(call.input.subagent_type);
  }
  return [...names];
}

/** Concurrent executions of one role retain its indicator until the last confirmed run ends. */
export function memberInvocations(lane: Lane, session?: Session): Record<string, number> {
  const children = childrenOf(lane), counts: Record<string, number> = Object.create(null);
  if (!children) return Object.fromEntries(workingMembers(lane, session).map((name) => [name, 1]));
  if (children.connected) for (const child of children.invocations) if (childActive(child) && child.member) counts[child.member] = (counts[child.member] ?? 0) + 1;
  return counts;
}

/** Only Claude History carries a process-liveness signal; other adapters report activity separately. */
export function sessionEnded(lane: Lane, session?: Session): boolean {
  return (lane.agent ?? "claude") === "claude" && session?.live === false;
}
