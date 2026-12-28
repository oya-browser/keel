// Attention's dialog, loaded when it is opened: what waits on the person first, then what is news,
// then every job, each row answerable where it stands — a request's own card, Mark read, Resume.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { attentionCoverage, attentionItems, attentionSelection } from "../attention";
import { Dialog } from "./kit";
import { useSavedItems, type Rows } from "./Attention";
import { AttentionRow, SavedAttentionRow, type SavedRow } from "./AttentionRow";
import { DoneRows, JobTimeline, WorkingRow } from "./JobRows";
import { jobGroups, type JobGroups } from "../jobs";
import { openTask, orderAttention } from "../delivery";

function useAttentionModal(root: React.RefObject<HTMLDivElement | null>, ids: string[]) {
  const focused = useRef<{ id: string; element: HTMLElement } | undefined>(undefined);
  const previous = useRef(ids);
  useEffect(() => {
    const backdrop = root.current?.closest(".dialog-backdrop");
    const siblings = [...(backdrop?.parentElement?.children ?? [])].filter((element): element is HTMLElement => element instanceof HTMLElement && element !== backdrop);
    const before = siblings.map((element) => element.inert);
    siblings.forEach((element) => { element.inert = true; });
    return () => siblings.forEach((element, index) => { element.inert = before[index]; });
  }, [root]);
  // After every draw, because a row can lose its focused button in place (Mark read) or be drawn
  // again in another group (an answered request goes to Working). A press on empty space also leaves
  // focus on the body, but its button is still there, so nothing is moved then.
  useEffect(() => {
    const was = focused.current;
    if (was && !was.element.isConnected && document.activeElement === document.body) {
      const at = previous.current.indexOf(was.id);
      const next = [was.id, ...previous.current.slice(at + 1), ...previous.current.slice(0, Math.max(at, 0)).reverse()].find((id) => ids.includes(id));
      const row = next && root.current?.querySelector<HTMLElement>(`[data-attention-row="${CSS.escape(next)}"] > .actions button`);
      (row || root.current?.querySelector<HTMLElement>(".attention-close"))?.focus();
    }
    previous.current = ids;
  });
  return (target: EventTarget) => {
    const element = target as HTMLElement, id = element.closest<HTMLElement>("[data-attention-row]")?.dataset.attentionRow;
    focused.current = id ? { id, element } : undefined;
  };
}

/** Every row in the order it is drawn, each once, by the id its element carries. */
const rowIds = (groups: JobGroups<SavedRow>) => [
  ...[...groups.needs, ...groups.updates].map((row) => row.kind === "live" ? row.item.lane : `${row.item.project}:${row.item.id}`),
  ...[...groups.working, ...groups.done, ...groups.unknown].map((row) => row.lane),
];

/** Coverage is explicit: opening the dialog does not load dormant lanes or claim global health. */
export function AttentionDialog({ close, activate, openProject, openRecurring }: { close: () => void; activate: (lane: string) => void; openProject: () => Promise<unknown>; openRecurring?: (project: string) => void }) {
  const [picking, setPicking] = useState(false), [error, setError] = useState<string>();
  const order = useStore((state) => state.order), projects = useStore((state) => state.projects), lanes = useStore((state) => state.lanes);
  const source = useMemo(() => ({ order, projects, lanes }), [order, projects, lanes]);
  const items = useMemo(() => attentionItems(source), [source]), coverage = attentionCoverage(source);
  const saved = useSavedItems(), rows=orderAttention(items,saved,order), groups = jobGroups(source, rows);
  const active = useStore((state) => state.active), select = useStore((state) => state.select);
  /** A lane that is only working or finished has no reason to act on: opening it is just going there. */
  const go = (lane: string) => { if (attentionSelection(source, lane)) activate(lane); else { select(lane); close(); } };
  async function openSaved(item: SavedRow) { try { if (item.recurring) { openRecurring?.(item.project); close(); } else if (item.task) { await openTask(item.project, item.ep, item.task, item.title); close(); } } catch (error) { setError(String(error)); } }
  const root = useRef<HTMLDivElement>(null), onFocus = useAttentionModal(root, rowIds(groups));
  const empty = !coverage.projects ? "Open a project to see questions, errors, failed checks, and new endings here." : coverage.unloaded ? "No loaded updates yet." : "You’re all caught up.";
  async function pick() {
    setPicking(true); setError(undefined);
    try { await openProject(); } catch { setError("Couldn’t open a project. Try again."); }
    finally { setPicking(false); }
  }
  return <Dialog title="Attention" onClose={close}><div className="attention-content" ref={root} onFocusCapture={(event) => onFocus(event.target)}>
    <p className="attention-subtitle">Every job across open projects</p>
    <span className="sr-only" role="status" aria-live="polite">{rows.length} items in Attention</span>
    <div className="attention-scroll">{!rows.length && <p className="attention-empty">{empty}</p>}
      <Groups groups={groups} first={rows[0]} activate={activate} open={openSaved} go={go} />
      <JobTimeline lane={active} /></div>
    {!!groups.reconnecting && <p className="attention-coverage">{groups.reconnecting} conversation{groups.reconnecting === 1 ? "" : "s"} reconnecting.</p>}
    {!!coverage.unloaded && <p className="attention-coverage">{coverage.unloaded} conversation{coverage.unloaded === 1 ? " hasn’t" : "s haven’t"} loaded yet — open {coverage.unloaded === 1 ? "it" : "them"} to see {coverage.unloaded === 1 ? "its" : "their"} updates.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="actions attention-footer">{!coverage.projects && <button className="primary" disabled={picking} onClick={() => void pick()}>{picking ? "Opening project…" : "Open project…"}</button>}<button className={`attention-close${!rows.length && coverage.projects ? " primary" : ""}`} onClick={close}>Close</button></div>
  </div></Dialog>;
}

/** One named list with its count, or nothing when it is empty. */
function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (!count) return null;
  return <section className="attention-group" aria-label={title}>
    <h3 className="attention-group-title">{title}<span className="attention-group-count">{count}</span></h3>
    {children}
  </section>;
}

/** What waits on the person, then what is news, then the jobs themselves; only the very first row is primary. */
function Groups({ groups, first, activate, open, go }: { groups: JobGroups<SavedRow>; first?: Rows[number]; activate: (lane: string) => void; open: (item: SavedRow) => Promise<void>; go: (lane: string) => void }) {
  const list = (rows: Rows) => <ol className="attention-list">{rows.map((row) => row.kind === "live"
    ? <AttentionRow key={row.item.lane} item={row.item} first={row === first} activate={activate} />
    : <SavedAttentionRow key={`${row.item.project}:${row.item.id}`} item={row.item} first={row === first} open={open} />)}</ol>;
  return <>
    <Group title="Needs you" count={groups.needs.length}>{list(groups.needs)}</Group>
    <Group title="Updates" count={groups.updates.length}>{list(groups.updates)}</Group>
    <Group title="Working" count={groups.working.length}><ol className="attention-list">{groups.working.map((row) => <WorkingRow key={row.lane} row={row} open={go} />)}</ol></Group>
    <Group title="Done" count={groups.done.length}><DoneRows rows={groups.done} open={go} /></Group>
    <Group title="Status unknown" count={groups.unknown.length}><DoneRows rows={groups.unknown} open={go} /></Group>
  </>;
}
