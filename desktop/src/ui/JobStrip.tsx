// The job on screen, above its conversation: who has it now, who had it, and how each part ended.
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useStore } from "../store";
import { currentStage, jobFacts, jobOf, needsCount, SHOWN_MS, STAGE_LIMIT, STAGES_NAMED, type Job, type Stage } from "../jobs";
import { clock, tokens } from "../turn-facts";
import { childScope, patchPane } from "../subagents";
import { requestChatFocus } from "../chat-focus";
import { useAttentionRows } from "./Attention";
import { Elapsed, promptLine } from "./Turn";
import { Icon } from "./icons";
import "./JobStrip.css";

/** What a stage is called where it is drawn: a repeat is counted, not listed twice. */
export const stageName = (stage: Stage) => stage.runs > 1 ? `${stage.role} ×${stage.runs}` : stage.role;
/** Read aloud, a stage says who and how it stands, never a time that would change under the reader. */
export const stageLabel = (stage: Stage) => [stage.role, stage.viking, stage.runs > 1 && `run ${stage.runs}`, stage.label.toLowerCase()].filter(Boolean).join(", ");
/** States whose word says more than the crew name would. */
const SPOKEN = new Set(["waiting", "failed", "stopped", "unknown", "reconnecting", "none"]);

/** A clock while it runs, a figure once it has ended, nothing when no time was reported. */
export function StageTime({ stage }: { stage: Stage }) {
  if (stage.since) return <Elapsed since={stage.since} />;
  return stage.ms && stage.ms >= SHOWN_MS ? <span className="num">{clock(stage.ms)}</span> : null;
}

function StageWords({ stage }: { stage: Stage }) {
  const under = SPOKEN.has(stage.state) || !stage.viking ? stage.label : stage.viking;
  const timed = !!stage.since || (stage.ms ?? 0) >= SHOWN_MS;
  return <span className="job-stage-words">
    <span className="job-stage-name">{stage.state === "failed" && <Icon name="x-circle" size={12} />}{stageName(stage)}</span>
    <span className="job-stage-who"><span className="job-stage-crew">{under}</span>{timed && <span className="job-stage-time"> · <StageTime stage={stage} /></span>}</span>
  </span>;
}

function Figures({ job }: { job: Job }) {
  const live = job.state === "working" || job.state === "waiting";
  return <span className="job-figures">
    {job.state !== "reconnecting" && (live ? job.startedAt && <Elapsed since={job.startedAt} /> : job.ms && <span className="num">{clock(job.ms)}</span>)}
    {job.tokens && <span className="job-spend">{tokens(job.tokens.input)} in · {tokens(job.tokens.output)} out, main agent only</span>}
    {job.cost !== undefined && <span className="job-spend">${job.cost.toFixed(job.cost < 1 ? 3 : 2)}</span>}
  </span>;
}

const STEP: Record<string, (at: number, last: number) => number> = {
  ArrowRight: (at, last) => Math.min(last, at + 1), ArrowLeft: (at) => Math.max(0, at - 1), Home: () => 0, End: (_at, last) => last,
};

/** One tab stop for the whole row, as a toolbar: arrows move along it, Escape goes back to typing. */
function Stages({ lane, job, open, showAttention }: { lane: string; job: Job; open: (stage: Stage) => void; showAttention: () => void }) {
  const row = useRef<HTMLDivElement>(null), [at, setAt] = useState(0);
  // Only a stage that joins while the strip is on screen arrives; opening a lane replays nothing.
  const [first] = useState(() => new Set(job.stages.map((stage) => stage.id)));
  const over = Math.max(0, job.stages.length - STAGE_LIMIT), shown = job.stages.slice(over);
  const lead = [...(job.cut ? [{ id: "cut", text: "Earlier helpers may not be shown", label: "Earlier helpers may not be shown. Open all jobs" }] : []), ...(over ? [{ id: "more", text: `+${over}`, label: `${over} earlier stages. Open all jobs` }] : [])];
  const last = lead.length + shown.length - 1, current = Math.min(at, last);
  function keys(event: KeyboardEvent) {
    if (event.key === "Escape") { event.preventDefault(); return requestChatFocus(lane); }
    if (!Object.hasOwn(STEP, event.key)) return;
    event.preventDefault();
    const next = STEP[event.key](current, last);
    setAt(next); row.current?.querySelectorAll("button")[next]?.focus();
  }
  return <div ref={row} className={`job-stages${last >= STAGES_NAMED ? " is-many" : ""}`} role="toolbar" aria-label="Job stages" onKeyDown={keys}>
    {lead.map((item, index) => <button key={item.id} className="job-more" tabIndex={index === current ? 0 : -1} aria-label={item.label} onFocus={() => setAt(index)} onClick={showAttention}>{item.text}</button>)}
    {shown.map((stage, index) => <button key={stage.id} className={`job-stage is-${stage.state}${first.has(stage.id) ? "" : " is-new"}`} data-stage={stage.id} tabIndex={lead.length + index === current ? 0 : -1} aria-label={stageLabel(stage)} title={stage.detail ?? `${stageName(stage)} · ${stage.label}`} onFocus={() => setAt(lead.length + index)} onClick={() => open(stage)}>
      <span className="job-bar" aria-hidden="true" /><StageWords stage={stage} />
    </button>)}
  </div>;
}

/** Each stage opens its own evidence; one with nothing more to show opens the job's timeline. */
function openStage(lane: string, stage: Stage, activate: (lane: string) => void, showAttention: () => void) {
  if (stage.kind === "main" && stage.state === "waiting") return activate(lane);
  if (stage.kind === "helper" && stage.invocation && (stage.state === "working" || stage.state === "waiting")) return patchPane(childScope(useStore.getState().lanes[lane]), { reveal: stage.invocation });
  if (stage.kind === "checks") return useStore.setState({ panelTab: "turns" });
  if (stage.kind === "saved") return useStore.setState({ panelTab: "git" });
  if (stage.url && /^https?:\/\//i.test(stage.url)) return void openUrl(stage.url).catch(() => useStore.setState({ panelTab: "git" }));
  showAttention();
}

/** Always on, and absent until the lane has a job. It reads facts, so streamed text does not redraw it. */
export function JobStrip({ lane, showAttention, activate }: { lane: string; showAttention: () => void; activate: (lane: string) => void }) {
  const facts = useStore(useShallow((s) => { const l = s.lanes[lane]; return l && jobFacts(l, !!s.projects[l.project]?.error); }));
  const needs = needsCount(useAttentionRows());
  const job = useMemo(() => facts && jobOf(facts), [facts]);
  if (!job) return null;
  const now = currentStage(job);
  return <section className="job-strip" aria-label="This job">
    <div className="job-head">
      <strong className="job-ask" title={job.ask ?? undefined}>{promptLine(job.ask)}</strong>
      <Figures job={job} />
      <button className={`job-chip${needs ? " needs" : ""}`} aria-haspopup="dialog" onClick={showAttention}>{needs ? `${needs} need${needs === 1 ? "s" : ""} you` : "All jobs"}</button>
    </div>
    <Stages key={job.turn} lane={lane} job={job} showAttention={showAttention} open={(stage) => openStage(lane, stage, activate, showAttention)} />
    <p className="job-now" aria-hidden="true">{stageName(now)}{now.viking && ` · ${now.viking}`} · {now.label}</p>
  </section>;
}
