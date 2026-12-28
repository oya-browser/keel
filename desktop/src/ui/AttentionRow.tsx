// One Attention row as a message: who, where, when, what the agent last said, and the answer
// that resolves it right there — a waiting request's own card, Mark read, or Resume.
import { useEffect, useRef, useState } from "react";
import { useStore, type Lane } from "../store";
import type { AttentionItem } from "../attention";
import { ago, lastAt } from "../when";
import { AgentMark } from "./AgentMark";
import { Row as RequestCard } from "./Approvals";
import { Icon, type IconName } from "./icons";
import { resumeSchedules, type SavedAttention } from "../delivery";
import type { Endpoint } from "../api";

const REASON_ICON: Record<string, IconName> = { input: "hand", error: "x-circle", checks: "x-circle", update: "list" };
/** How much of the agent's last words a row shows; two clamped lines need no more. */
const PREVIEW_CHARS = 280;

/** What the agent last said in the lane's newest turn, from what is already loaded. */
export function lastWords(l?: Lane): string {
  const t = l?.conv.turns.at(-1);
  for (const step of [...(t?.steps ?? [])].reverse()) {
    const b = step.startsWith("b:") ? t?.blocks[step.slice(2)] : undefined;
    if (b?.kind === "say" && b.text.trim()) return b.text.trim().replace(/\s+/g, " ").slice(0, PREVIEW_CHARS);
  }
  return "";
}

/** How long ago, with the full date on hover. */
export function When({ at }: { at: number }) {
  if (!at) return null;
  const iso = new Date(at).toISOString();
  return <time className="attention-time" dateTime={iso} title={new Date(at).toLocaleString()}>{ago(iso)}</time>;
}

/** Narrow selections, so a lane streaming elsewhere re-renders only its own row. */
function useLaneFacts(id: string) {
  return {
    agent: useStore((s) => s.lanes[id]?.agent),
    unseen: useStore((s) => !!s.lanes[id]?.unseen),
    at: useStore((s) => lastAt(s.lanes[id])),
    words: useStore((s) => lastWords(s.lanes[id])),
    request: useStore((s) => s.lanes[id]?.pending[0]),
    count: useStore((s) => s.lanes[id]?.pending.length ?? 0),
  };
}

/** Where focus may land on its own: the row's Open, never a card's Allow — Enter would answer. */
const ROW_ACTION = ":scope > .actions button";

/** Answering a card in a row that stays (another request waits, or news) drops focus on the
 *  body: the card's own `after()` aims at the terminal, which is inert behind the dialog. */
function useKeepFocus(request?: string) {
  const row = useRef<HTMLLIElement>(null), was = useRef(request);
  useEffect(() => {
    if (was.current !== request && document.activeElement === document.body) row.current?.querySelector<HTMLElement>(ROW_ACTION)?.focus();
    was.current = request;
  }, [request]);
  return row;
}

/** A lane that needs the person or has news. A waiting request is answered in the row. */
export function AttentionRow({ item, first, activate }: { item: AttentionItem; first: boolean; activate: (lane: string) => void }) {
  const f = useLaneFacts(item.lane), markSeen = useStore((s) => s.markSeen);
  const inline = f.request && !item.disconnected;
  const row = useKeepFocus(f.request?.id);
  return <li ref={row} className={`attention-row${f.unseen ? " unread" : ""}`} data-attention-row={item.lane}>
    <div className="attention-identity">
      <div className="attention-head">
        <AgentMark agent={f.agent} size={16} />
        <strong className="attention-title" title={item.title}>{item.title}</strong>
        <span className="attention-project" title={item.project}>{item.projectName}</span>
        <When at={f.at} />
      </div>
      {f.words && <p className="attention-preview">{f.words}</p>}
      <ul className="attention-reasons">{item.reasons.map((reason, index) => <li key={`${reason.kind}:${index}`} className={`attention-reason ${reason.kind}`}>
        <Icon name={REASON_ICON[reason.kind]} size={14} /><span>{reason.text}</span>
      </li>)}</ul>
      {item.disconnected && <p className="attention-disconnected">Disconnected — details may be out of date.</p>}
      {inline && <div className="attention-request"><RequestCard key={f.request!.id} lane={item.lane} p={f.request!} count={f.count} /></div>}
    </div>
    <div className="actions">
      <button className={first && !inline ? "primary" : undefined} onClick={() => activate(item.lane)} aria-label={`${item.action} — ${item.projectName} — ${item.title} — ${item.project}`}>{item.action}</button>
      {f.unseen && <button onClick={() => markSeen?.(item.lane)}>Mark read</button>}
    </div>
  </li>;
}

/** What a saved row needs beyond the task: where it lives and whether that daemon answers. */
export type SavedRow = SavedAttention & { project: string; projectName: string; ep: Endpoint; disconnected: boolean };

/** Resume for the paused dispatcher, with its own pending and failed states. */
function Resume({ ep, disabled, first }: { ep: Endpoint; disabled: boolean; first: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const go = () => { setBusy(true); setError(undefined); resumeSchedules(ep).catch((e) => setError(String(e))).finally(() => setBusy(false)); };
  return <>{error && <p className="error attention-row-error" role="alert">{error}</p>}<button className={first ? "primary" : undefined} disabled={disabled || busy} onClick={go}>{busy ? "Resuming…" : error ? "Try Again" : "Resume"}</button></>;
}

/** A task or schedule the daemon saved: its reasons and the surface that resolves it. */
export function SavedAttentionRow({ item, first, open }: { item: SavedRow; first: boolean; open: (item: SavedRow) => Promise<void> }) {
  const dispatcher = item.id === "dispatcher";
  return <li className="attention-row" data-attention-row={`${item.project}:${item.id}`}>
    <div className="attention-identity">
      <div className="attention-head"><Icon name="list" size={16} /><strong className="attention-title">{item.title}</strong><span className="attention-project">{item.projectName}</span></div>
      <ul className="attention-reasons">{item.reasons.map((reason, index) => <li key={index} className="attention-reason"><span>{reason}</span></li>)}</ul>
      {item.disconnected && <p className="attention-disconnected">Disconnected — saved details may be out of date.</p>}
    </div>
    <div className="actions">
      {dispatcher && <Resume ep={item.ep} disabled={item.disconnected} first={first} />}
      <button className={first && !dispatcher ? "primary" : undefined} onClick={() => void open(item)}>{item.recurring ? "View Schedules" : "Open Task"}</button>
    </div>
  </li>;
}
