// A job is a lane's latest turn, told as the stages that really happened. Nothing here predicts one.
// Free of colours, sizes and DOM, so any surface that draws a job reads the same facts.
import type { Agent, Lane } from "../store";
import { AGENT_NAME } from "../agent-marks";
import type { Turn } from "../reduce";
import { childActive, childrenOf, type ChildStatus, type Invocation } from "../subagents";
import { turnEnding } from "../attention";
import { waiting } from "../activity";
import { HELPER_HISTORY } from "./constants";
import { memberName } from "./names";
import { spent } from "./spent";

/** `steady` is an agent whose helper is working for it; `none` is a step that had nothing to do. */
export type StageState = "working" | "steady" | "waiting" | "done" | "failed" | "stopped" | "unknown" | "reconnecting" | "none";
/** One bar: who or what had the job, how it stands, and where its evidence is. */
export interface Stage {
  id: string; kind: "main" | "helper" | "checks" | "saved" | "pr"; role: string; runs: number;
  state: StageState; label: string; ms?: number; since?: number; invocation?: string; url?: string; detail?: string;
  /** What a live helper says it is doing, in its agent's own words. */
  activity?: string;
}
/** `cut` says older helpers of this turn may be missing; absent figures were not reported. */
export interface Job {
  turn: string; ask: string | null; state: StageState; stages: Stage[]; cut: boolean;
  startedAt?: string; ms?: number; tokens?: { input: number; output: number }; cost?: number;
}
/** Flat, with stable references only: compared shallowly, it does not change while text streams. */
export interface JobFacts extends Pick<Turn, "prompt" | "startedAt" | "ms" | "closed" | "ended" | "gate" | "commit" | "shared" | "usage" | "failures"> {
  turn: string; agent: Agent; running: boolean; waiting: boolean; offline: boolean; connected: boolean; truncated: boolean;
  children?: Invocation[]; mine: string; pr?: string;
}

const second = (stamp?: string | null) => (stamp ? Math.floor(Date.parse(stamp) / 1000) : NaN);
const CLAUDE_CHILD = "claude:";

/** Claude names a helper by the call that started it. Others are placed by when they started, to the
 *  second, since OpenCode drops the rest; one that reports no time cannot be placed, so it is left out. */
export function helpersOf(lane: Lane, turn: Turn): Invocation[] {
  const start = second(turn.startedAt);
  return (childrenOf(lane)?.invocations ?? []).filter((child) => child.id.startsWith(CLAUDE_CHILD)
    ? Object.hasOwn(turn.calls, child.id.slice(CLAUDE_CHILD.length))
    : second(child.started) >= start);
}

/** What a job is drawn from. Never the turn itself: every batch of streamed text replaces it. */
export function jobFacts(lane: Lane, offline: boolean): JobFacts | undefined {
  const turn = lane.conv.turns.at(-1);
  if (!turn) return;
  const children = childrenOf(lane);
  return {
    turn: turn.id, prompt: turn.prompt, startedAt: turn.startedAt, ms: turn.ms, closed: turn.closed, ended: turn.ended,
    gate: turn.gate, commit: turn.commit, shared: turn.shared, usage: turn.usage, failures: turn.failures,
    agent: lane.agent, running: lane.observation?.running ?? lane.running, waiting: waiting(lane) > 0, offline: offline || !!lane.disconnected,
    connected: children?.connected ?? true, truncated: !!children?.truncated, children: children?.invocations,
    mine: helpersOf(lane, turn).map((child) => child.id).join("\n"),
    pr: turn.commit && lane.git?.pr?.head === turn.commit ? lane.git.pr.url : undefined,
  };
}

const HELPER: Record<ChildStatus, [StageState, string]> = {
  working: ["working", "Working"], waiting: ["waiting", "Waiting"], done: ["done", "Done"], failed: ["failed", "Failed"],
  cancelled: ["stopped", "Stopped"], interrupted: ["stopped", "Stopped"], unknown: ["unknown", "Status unknown"],
};
const CHECKS: Record<string, [StageState, string]> = {
  running: ["working", "Checking"], passed: ["done", "Checks passed"], failed: ["failed", "Checks failed"],
  none: ["none", "No checks ran"], aborted: ["stopped", "Checks stopped"],
};
const ENDING = { done: ["done", "Done"], stopped: ["stopped", "Stopped"], failed: ["failed", "Did not finish"], unknown: ["unknown", "Status unknown"] } as const;

/** Several runs of one member are one stage: a live one speaks for them, otherwise the latest. */
function helperStage(key: string, runs: Invocation[], connected: boolean): Stage {
  const shown = runs.find((run) => run.status === "working") ?? runs.find(childActive) ?? runs.at(-1)!;
  const lost = !connected && childActive(shown);
  const [state, label]: [StageState, string] = lost ? ["reconnecting", "Reconnecting"] : HELPER[shown.status];
  return { id: `helper:${key}`, kind: "helper", role: memberName(shown.member), runs: runs.length, state, label, ...(lost ? {} : spent(runs)), invocation: shown.id, activity: childActive(shown) && !lost ? shown.activity ?? undefined : undefined };
}

function helperStages(facts: JobFacts): Stage[] {
  const mine = new Set(facts.mine.split("\n")), groups = new Map<string, Invocation[]>();
  const children = (facts.children ?? []).filter((child) => mine.has(child.id)).sort((a, b) => (Date.parse(a.started ?? "") || 0) - (Date.parse(b.started ?? "") || 0));
  for (const child of children) groups.set(child.member ?? "", [...(groups.get(child.member ?? "") ?? []), child]);
  return [...groups].map(([key, runs]) => helperStage(key, runs, facts.connected && !facts.offline));
}

function mainState(facts: JobFacts, helping: boolean): [StageState, string] {
  if (facts.offline) return ["reconnecting", "Reconnecting"];
  if (facts.waiting) return ["waiting", "Waiting for you"];
  if (facts.closed) return [...ENDING[turnEnding(facts)]];
  if (!facts.running) return ["unknown", "Status unknown"];
  return helping ? ["steady", "Waiting for a helper"] : ["working", "Working"];
}

function checksStage(facts: JobFacts): Stage[] {
  const status = facts.gate?.status ?? (facts.ended ? "none" : undefined);
  if (!status) return [];
  const [state, label]: [StageState, string] = status === "running" && facts.offline ? ["reconnecting", "Reconnecting"] : Object.hasOwn(CHECKS, status) ? CHECKS[status] : ["unknown", "Check result unavailable"];
  return [{ id: "checks", kind: "checks", role: "Checks", runs: 1, state, label }];
}

function savedStages(facts: JobFacts): Stage[] {
  const saved: Stage | undefined = facts.commit ? { id: "saved", kind: "saved", role: "Saved", runs: 1, state: "done", label: "Saved" }
    : facts.shared ? { id: "saved", kind: "saved", role: "Saved", runs: 1, state: "none", label: "Not saved", detail: facts.shared } : undefined;
  return [...(saved ? [saved] : []), ...(facts.pr ? [{ id: "pr", kind: "pr" as const, role: "Pull request", runs: 1, state: "done" as const, label: "Opened", url: facts.pr }] : [])];
}

/** Codex reports only the last response's tokens, and Claude's cost is the conversation's running
 *  total. Either would read as this job's own figure, so neither is given. */
function figures({ usage, agent }: JobFacts): Pick<Job, "tokens" | "cost"> {
  if (!usage) return {};
  return {
    tokens: agent !== "codex" && usage.output ? { input: usage.input + usage.cache_read + usage.cache_write, output: usage.output } : undefined,
    cost: agent === "opencode" ? usage.cost : undefined,
  };
}

/** The job as anyone draws it. Pure, so the strip, Attention and the café cannot disagree. */
export function jobOf(facts: JobFacts): Job {
  const helpers = helperStages(facts), helping = helpers.some((stage) => stage.state === "working");
  const [state, label] = mainState(facts, helping);
  const checks = checksStage(facts);
  const busy = state === "working" || state === "steady" || (state !== "waiting" && [...helpers, ...checks].some((stage) => stage.state === "working"));
  const settled = helpers.reduce((sum, stage) => sum + stage.runs, 0) >= HELPER_HISTORY;
  return {
    turn: facts.turn, ask: facts.prompt, state: busy ? "working" : state, cut: facts.truncated && settled,
    stages: [{ id: "main", kind: "main", role: AGENT_NAME[facts.agent] ?? "Agent", runs: 1, state, label }, ...helpers, ...checks, ...savedStages(facts)],
    startedAt: facts.startedAt, ms: facts.ms, ...figures(facts),
  };
}

/** The stage to name when there is room for one: what waits, then what works, then the last thing done. */
export function currentStage(job: Job): Stage {
  const latest = [...job.stages].reverse(), find = (state: StageState) => latest.find((stage) => stage.state === state);
  return find("waiting") ?? find("working") ?? find("steady") ?? latest[0];
}
