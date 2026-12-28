// Attention's entry, and the rows it counts: the one list the badge, the job strip's chip and the
// dialog are all drawn from. The dialog itself is `AttentionDialog`, loaded when it is opened.
import { useStore } from "../store";
import { attentionItems, type AttentionItem } from "../attention";
import { Icon } from "./icons";
import type { SavedRow } from "./AttentionRow";
import { projectDelivery, savedAttention, useDeliveryRevision, orderAttention } from "../delivery";

/** What waits on the person and what is news, live lanes and saved tasks in one order. */
export type Rows = ReturnType<typeof orderAttention<SavedRow>>;

/** Saved tasks and paused schedules of every open project, as the daemon last reported them. */
export function useSavedItems(): SavedRow[] {
  useDeliveryRevision();
  const projects = useStore((s) => s.projects), order = useStore((s) => s.order);
  return order.flatMap((path) => {
    const project = projects[path], ep = project?.endpoint;
    if (!ep) return [];
    const data = projectDelivery(ep);
    return savedAttention(data?.tasks, data?.schedules).map((item) => ({ ...item, project: path, projectName: project.name, ep, disconnected: !!data?.error }));
  });
}

/** The rows the dialog draws, counted the same way everywhere, so a badge, the job strip's chip and
 *  the list cannot disagree. A primitive selector keeps streaming text from rerendering its reader. */
export function useAttentionRows(): Rows {
  const liveSignature = useStore((state) => JSON.stringify(attentionItems(state))), saved = useSavedItems();
  const order = useStore((state) => state.order);
  return orderAttention(JSON.parse(liveSignature) as AttentionItem[], saved, order);
}

/** The way in, and how many things in it are unanswered or unread. */
export function AttentionButton({ open }: { open: () => void }) {
  const rows = useAttentionRows(), saved = rows.some((row) => row.kind === "saved"), count = rows.length;
  return <button className="attention-entry" onClick={open} aria-haspopup="dialog" aria-label={`Attention · ${count} ${saved ? "items" : count === 1 ? "lane" : "lanes"}`}>
    <Icon name="list" size={16} /><span>Attention</span>{count > 0 && <span className="attention-count">{count}</span>}
  </button>;
}
