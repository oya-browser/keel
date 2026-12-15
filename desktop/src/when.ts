// When a lane last heard anything, and how long ago that reads: shared by the sidebar and Attention.
import type { Lane } from "./store";

/** When the lane last heard anything: its last turn's end, or its start while it runs. A number,
 *  so a selector is stable between store updates. */
export function lastAt(l?: Lane): number {
  const t = l?.conv.turns.at(-1);
  const start = t?.startedAt ? Date.parse(t.startedAt) : NaN;
  return Number.isFinite(start) ? start + (t?.ms ?? 0) : 0;
}

/** "now", "4m ago", "3h ago", "2d ago" — in words: a bare "1m" beside a lane read as a count. */
export function ago(stamp?: string | null): string {
  if (!stamp) return "";
  const s = (Date.now() - Date.parse(stamp)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
