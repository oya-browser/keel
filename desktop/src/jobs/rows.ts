// Attention's groups. A lane is in exactly one: the first that fits it.
import { attentionLanes, turnEnding, type AttentionSource } from "../attention";
import { ATTENTION_PRIORITY } from "../delivery/constants";
import type { SupervisionRow } from "../delivery/attention-order";
import type { SavedAttention } from "../delivery";
import { childActive, childrenOf } from "../subagents";
import { lastAt } from "../when";
import { jobFacts, jobOf, type Job } from "./model";

/** A lane shown for its job rather than for something it needs. */
export interface JobRow { lane: string; project: string; projectName: string; title: string; job: Job; unseen: boolean; at: number; helping: boolean }
type Saved = SavedAttention & { project: string };
/** `needs` and `updates` keep Attention's own rows; `unknown` lanes stopped without anything saying how;
 *  `reconnecting` lanes have no trustworthy state to list. */
export interface JobGroups<S extends Saved> { needs: SupervisionRow<S>[]; updates: SupervisionRow<S>[]; working: JobRow[]; done: JobRow[]; unknown: JobRow[]; reconnecting: number }

const isNeed = (row: { priority: number }) => row.priority < ATTENTION_PRIORITY.correction;
/** What the "needs you" count is: the rows of that group, and nothing else. */
export const needsCount = (rows: { priority: number }[]): number => rows.filter(isNeed).length;

/** An unread ending is news until it is known how it ended; then it is a finished job. A saved task's
 *  row names the task and not its conversations, so those are still listed for their own jobs. */
export function jobGroups<S extends Saved>(source: AttentionSource, rows: SupervisionRow<S>[]): JobGroups<S> {
  const news = new Map<SupervisionRow<S>, string>(rows.flatMap((row) => row.kind === "live" && row.priority === ATTENTION_PRIORITY.update && row.item.reasons.length === 1 ? [[row, row.item.lane] as const] : []));
  const taken = new Set(rows.flatMap((row) => news.has(row) ? [] : row.kind === "live" ? [row.item.lane] : []));
  const working: JobRow[] = [], done: JobRow[] = [], unknown: JobRow[] = [], listed = new Set<string>();
  const unread = new Set(news.values());
  let reconnecting = 0;
  for (const lane of attentionLanes(source)) {
    const facts = taken.has(lane.id) ? undefined : jobFacts(lane, !!source.projects[lane.project]?.error);
    if (!facts) continue;
    if (facts.offline) { reconnecting++; continue; }
    const job = jobOf(facts), children = childrenOf(lane), helping = !!children?.connected && children.invocations.some(childActive);
    const row = { lane: lane.id, project: lane.project, projectName: source.projects[lane.project]!.name, title: lane.title, job, unseen: !!lane.unseen, at: lastAt(lane), helping };
    if (job.state === "working" || helping) working.push(row);
    else if (facts.closed && turnEnding(facts) !== "unknown") done.push(row);
    else if (unread.has(lane.id)) continue;
    else unknown.push(row);
    listed.add(lane.id);
  }
  for (const rows of [done, unknown]) rows.sort((a, b) => Number(b.unseen) - Number(a.unseen) || b.at - a.at);
  return { needs: rows.filter(isNeed), updates: rows.filter((row) => !isNeed(row) && !listed.has(news.get(row) ?? "")), working, done, unknown, reconnecting };
}
