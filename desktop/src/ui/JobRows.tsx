// Jobs as Attention lists them: what works now, what ended, and how the lane on screen got here.
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store";
import { attentionEnding, turnEnding } from "../attention";
import { currentStage, DONE_SHOWN, jobFacts, jobOf, SHOWN_MS, type Job, type JobRow, type Stage } from "../jobs";
import { AgentMark } from "./AgentMark";
import { lastWords, When } from "./AttentionRow";
import { stageName, StageTime } from "./JobStrip";
import { Elapsed, promptLine } from "./Turn";
import "./JobStrip.css";

function Head({ row }: { row: JobRow }) {
  const agent = useStore((s) => s.lanes[row.lane]?.agent);
  return <div className="attention-head">
    <AgentMark agent={agent} size={16} />
    <strong className="attention-title" title={row.title}>{row.title}</strong>
    <span className="attention-project" title={row.project}>{row.projectName}</span>
    {row.job.state === "working" && row.job.startedAt ? <span className="attention-time"><Elapsed since={row.job.startedAt} /></span> : <When at={row.at} />}
  </div>;
}

/** The bars are read in the line above them, so they are hidden from a screen reader. */
function Bars({ job }: { job: Job }) {
  return <div className="job-mini" aria-hidden="true">{job.stages.map((stage) => <span key={stage.id} className={`is-${stage.state}`}><span className="job-bar" /></span>)}</div>;
}

function Actions({ row, open }: { row: JobRow; open: (lane: string) => void }) {
  const markSeen = useStore((s) => s.markSeen);
  return <div className="actions">
    <button onClick={() => open(row.lane)} aria-label={`Open ${row.title}, ${row.projectName}`}>Open</button>
    {row.unseen && <button onClick={() => markSeen(row.lane)} aria-label={`Mark ${row.title} read`}>Mark read</button>}
  </div>;
}

const withWhom = (stage: Stage) => stage.kind === "helper" && stage.viking ? `${stageName(stage)}, with the ${stage.viking}` : stageName(stage);

/** A turn that has ended can still have a helper at work, and says that rather than its last stage. */
export function WorkingRow({ row, open }: { row: JobRow; open: (lane: string) => void }) {
  const line = row.job.state === "working" ? withWhom(currentStage(row.job)) : "A helper is still working";
  return <li className={`attention-row${row.unseen ? " unread" : ""}`} data-attention-row={row.lane}>
    <div className="attention-identity"><Head row={row} /><p className="job-line">{line}</p><Bars job={row.job} /></div>
    <Actions row={row} open={open} />
  </li>;
}

function DoneRow({ row, open }: { row: JobRow; open: (lane: string) => void }) {
  const words = useStore((s) => row.unseen ? lastWords(s.lanes[row.lane]) : ""), ending = useStore((s) => {
    const turn = s.lanes[row.lane]?.conv.turns.at(-1);
    return turnEnding(turn) === "unknown" ? "No ending was reported" : attentionEnding(turn);
  });
  return <li className={`attention-row${row.unseen ? " unread" : ""}`} data-attention-row={row.lane}>
    <div className="attention-identity"><Head row={row} />{words && <p className="attention-preview">{words}</p>}<p className="job-line">{ending}</p></div>
    <Actions row={row} open={open} />
  </li>;
}

/** Newest first, a screenful at a time: every open conversation ends up here. */
export function DoneRows({ rows, open }: { rows: JobRow[]; open: (lane: string) => void }) {
  const [shown, setShown] = useState(DONE_SHOWN), more = Math.min(DONE_SHOWN, rows.length - shown);
  const list = useRef<HTMLOListElement>(null);
  // The last press takes its own button away, so the keyboard goes on from the first row it showed.
  useEffect(() => {
    if (shown > DONE_SHOWN && document.activeElement === document.body) list.current?.children[shown - DONE_SHOWN]?.querySelector<HTMLElement>(".actions button")?.focus();
  }, [shown]);
  return <>
    <ol ref={list} className="attention-list">{rows.slice(0, shown).map((row) => <DoneRow key={row.lane} row={row} open={open} />)}</ol>
    {more > 0 && <div className="actions"><button onClick={() => setShown(shown + DONE_SHOWN)}>Show {more} more</button></div>}
  </>;
}

/** Time is given only where something reported it; an agent's own share of a turn is never known. */
export function JobTimeline({ lane }: { lane?: string }) {
  const facts = useStore(useShallow((s) => { const l = lane ? s.lanes[lane] : undefined; return l && jobFacts(l, !!s.projects[l.project]?.error); }));
  const job = useMemo(() => facts && jobOf(facts), [facts]);
  if (!job) return null;
  return <section className="attention-group" aria-label="How this job went">
    <h3 className="attention-group-title">How this job went</h3>
    <p className="job-line" title={job.ask ?? undefined}>{promptLine(job.ask)}</p>
    <table className="job-timeline"><tbody>{job.stages.map((stage) => <tr key={stage.id} className={`is-${stage.state}`}>
      <th scope="row">{stageName(stage)}{stage.viking && <small>{stage.viking}</small>}</th>
      <td><span className="job-bar" aria-hidden="true" /></td>
      <td>{stage.label}{stage.kind === "helper" && <> · {stage.since || (stage.ms ?? 0) >= SHOWN_MS ? <StageTime stage={stage} /> : stage.ms === undefined ? "No time reported" : "under 1s"}</>}</td>
    </tr>)}</tbody></table>
  </section>;
}
