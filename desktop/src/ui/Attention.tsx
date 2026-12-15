// One inbox across open projects: what waits on the person first, then what is news, each row
// answerable where it stands — a request's own card, Mark read, Resume — or opened.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { attentionCoverage, attentionItems, type AttentionItem } from "../attention";
import { Dialog } from "./kit";
import { Icon } from "./icons";
import { AttentionRow, SavedAttentionRow, type SavedRow } from "./AttentionRow";
import { ATTENTION_PRIORITY } from "../delivery/constants";
import { projectDelivery,savedAttention,useDeliveryRevision,openTask,orderAttention } from "../delivery";

function useSavedItems(): SavedRow[] {
  useDeliveryRevision();
  const projects = useStore((s) => s.projects), order = useStore((s) => s.order);
  return order.flatMap((path) => {
    const project = projects[path], ep = project?.endpoint;
    if (!ep) return [];
    const data = projectDelivery(ep);
    return savedAttention(data?.tasks, data?.schedules).map((item) => ({ ...item, project: path, projectName: project.name, ep, disconnected: !!data?.error }));
  });
}

/** A primitive selector keeps streaming text in other lanes from rerendering the entry. */
export function AttentionButton({ open }: { open: () => void }) {
  const liveSignature = useStore((state) => JSON.stringify(attentionItems(state))), saved = useSavedItems();
  const order = useStore((state) => state.order);
  // The rows the dialog draws, counted the same way, so the badge and the list cannot disagree.
  const count = orderAttention(JSON.parse(liveSignature) as AttentionItem[], saved, order).length;
  return <button className="attention-entry" onClick={open} aria-haspopup="dialog" aria-label={`Attention · ${count} ${saved.length ? "items" : count === 1 ? "lane" : "lanes"}`}>
    <Icon name="list" size={16} /><span>Attention</span>{count > 0 && <span className="attention-count">{count}</span>}
  </button>;
}

export { AttentionRow } from "./AttentionRow";

function useAttentionModal(root: React.RefObject<HTMLDivElement | null>, ids: string[]) {
  const focused = useRef<string | undefined>(undefined);
  const previous = useRef(ids);
  useEffect(() => {
    const backdrop = root.current?.closest(".dialog-backdrop");
    const siblings = [...(backdrop?.parentElement?.children ?? [])].filter((element): element is HTMLElement => element instanceof HTMLElement && element !== backdrop);
    const before = siblings.map((element) => element.inert);
    siblings.forEach((element) => { element.inert = true; });
    return () => siblings.forEach((element, index) => { element.inert = before[index]; });
  }, [root]);
  useEffect(() => {
    if (focused.current && !ids.includes(focused.current) && document.activeElement === document.body) {
      const at = previous.current.indexOf(focused.current);
      const next = [...previous.current.slice(at + 1), ...previous.current.slice(0, at).reverse()].find((id) => ids.includes(id));
      const row = next && root.current?.querySelector<HTMLElement>(`[data-attention-row="${CSS.escape(next)}"] > .actions button`);
      (row || root.current?.querySelector<HTMLElement>(".attention-close"))?.focus();
    }
    previous.current = ids;
  }, [ids, root]);
  return (target: EventTarget) => { focused.current = (target as HTMLElement).closest<HTMLElement>("[data-attention-row]")?.dataset.attentionRow; };
}

/** Coverage is explicit: opening the dialog does not load dormant lanes or claim global health. */
export function AttentionDialog({ close, activate, openProject, openRecurring }: { close: () => void; activate: (lane: string) => void; openProject: () => Promise<unknown>; openRecurring?: (project: string) => void }) {
  const [picking, setPicking] = useState(false), [error, setError] = useState<string>();
  const order = useStore((state) => state.order), projects = useStore((state) => state.projects), lanes = useStore((state) => state.lanes);
  const source = useMemo(() => ({ order, projects, lanes }), [order, projects, lanes]);
  const items = useMemo(() => attentionItems(source), [source]), coverage = attentionCoverage(source);
  const saved = useSavedItems(), rows=orderAttention(items,saved,order);
  async function openSaved(item: SavedRow) { try { if (item.recurring) { openRecurring?.(item.project); close(); } else if (item.task) { await openTask(item.project, item.ep, item.task, item.title); close(); } } catch (error) { setError(String(error)); } }
  const root = useRef<HTMLDivElement>(null), onFocus = useAttentionModal(root, rows.map(row=>row.kind==="live"?row.item.lane:`${row.item.project}:${row.item.id}`));
  const empty = !coverage.projects ? "Open a project to see questions, errors, failed checks, and new endings here." : coverage.unloaded ? "No loaded updates yet." : "You’re all caught up.";
  async function pick() {
    setPicking(true); setError(undefined);
    try { await openProject(); } catch { setError("Couldn’t open a project. Try again."); }
    finally { setPicking(false); }
  }
  return <Dialog title="Attention" onClose={close}><div className="attention-content" ref={root} onFocusCapture={(event) => onFocus(event.target)}>
    <p className="attention-subtitle">Across open projects</p>
    <span className="sr-only" role="status" aria-live="polite">{rows.length} items in Attention</span>
    <div className="attention-scroll">{rows.length ? <Groups rows={rows} activate={activate} open={openSaved} /> : <p className="attention-empty">{empty}</p>}</div>
    {!!coverage.unloaded && <p className="attention-coverage">{coverage.unloaded} conversation{coverage.unloaded === 1 ? " hasn’t" : "s haven’t"} loaded yet — open {coverage.unloaded === 1 ? "it" : "them"} to see {coverage.unloaded === 1 ? "its" : "their"} updates.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="actions attention-footer">{!coverage.projects && <button className="primary" disabled={picking} onClick={() => void pick()}>{picking ? "Opening project…" : "Open project…"}</button>}<button className={`attention-close${!rows.length && coverage.projects ? " primary" : ""}`} onClick={close}>Close</button></div>
  </div></Dialog>;
}

type Rows = ReturnType<typeof orderAttention<SavedRow>>;
/** Waiting on the person, then news: a row is news once its first reason is a correction or an ending. */
const GROUPS = [{ title: "Needs you", news: false }, { title: "Updates", news: true }];

/** The two halves, newest-first within each as the order gives them; only the very first row is primary. */
function Groups({ rows, activate, open }: { rows: Rows; activate: (lane: string) => void; open: (item: SavedRow) => Promise<void> }) {
  const first = rows[0];
  return <>{GROUPS.map(({ title, news }) => {
    const mine = rows.filter((row) => (row.priority >= ATTENTION_PRIORITY.correction) === news);
    if (!mine.length) return null;
    return <section key={title} className="attention-group" aria-label={title}>
      <h3 className="attention-group-title">{title}<span className="attention-group-count">{mine.length}</span></h3>
      <ol className="attention-list">{mine.map((row) => row.kind === "live"
        ? <AttentionRow key={row.item.lane} item={row.item} first={row === first} activate={activate} />
        : <SavedAttentionRow key={`${row.item.project}:${row.item.id}`} item={row.item} first={row === first} open={open} />)}</ol>
    </section>;
  })}</>;
}
