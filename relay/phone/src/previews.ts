// Receipts are display-only. Acknowledged chats survive a reload until their prompts appear.
// Terminal echoes stay in memory and never become a queue or a retry.
import type { Queued } from "./controller";
import type { LaneView } from "./fold";
import { promptWords, type Turn } from "../../../desktop/src/reduce";

export const MAX_VISIBLE = 8;

/** Only a confirmed Chat can be restored. Never restore attachments or execution options. */
export interface Receipt { id: string; text: string; steerAfter?: number }

/** A terminal preview can be in flight and may have file names in the PTY's echo. */
export interface Preview extends Receipt { terminal: boolean; sending: boolean; paths?: string[]; unconfirmed?: string }

/** Only the terminal composer needs room for one more uncertain command. Raw keys are independent. */
export function awaitingChecks(rows: Preview[] = []) {
  return rows.length >= MAX_VISIBLE && rows.every((row) => row.unconfirmed);
}

function matches(row: Preview, text: string) {
  const words = promptWords(text);
  if (!row.paths?.length) return words === promptWords(row.text);
  const note = "Attached files in this checkout (read them):";
  const mark = text.lastIndexOf(note);
  if (mark < 0 || !text.slice(0, mark).trimEnd().endsWith(row.text.trim())) return false;
  // Photos append to any existing line. The ordered upload paths uniquely identify this send.
  const files = text.slice(mark + note.length).trim().split(/\s+/);
  return files.length === row.paths.length && row.paths.every((path, i) => files[i] === path);
}

// Both live transcripts carry messages typed mid-turn as individual user blocks.
function* prompts(turn: Turn) {
  if (!turn.key) return;
  if (turn.prompt) yield { key: JSON.stringify([turn.key]), text: turn.prompt };
  for (const step of turn.steps) {
    if (!step.startsWith("b:")) continue;
    const block = turn.blocks[step.slice(2)];
    if (block?.kind === "you" && block.text) yield { key: JSON.stringify([turn.key, step]), text: block.text };
  }
}

/** One list per destination, shared across lane visits. A fresh destination clears it. */
export class Previews {
  rows: Preview[] = [];
  private after?: string;
  private seen = new Set<string>();

  /** Restore receipts without giving them a path into the sender. */
  constructor(saved: Receipt[] = []) {
    this.rows = saved.map(({ id, text, steerAfter }) => ({ id, text, steerAfter, terminal: false, sending: false }));
  }

  /** Chat receipts and pending sends share an atomic write, with separate lists. */
  receipts() {
    return this.rows.filter((r) => !r.terminal).map(({ id, text, steerAfter }) => ({ id, text, steerAfter }));
  }

  /** The receipt can arrive via HTTP or the journal, in either order. */
  accepted(item: Queued) {
    if (!item.changed && !this.rows.some((r) => r.id === item.id)) {
      this.add({ id: item.id, steerAfter: item.steerAfter, text: item.text || "See the attached picture.", terminal: false, sending: false });
    }
  }

  private add(row: Preview) {
    const next = [...this.rows, row];
    if (next.length > MAX_VISIBLE) next.splice(next.findIndex((r) => !r.unconfirmed), 1);
    this.rows = next;
  }

  /** The journal gives an exact request ID even when the provider rewrites a prompt. */
  shown(id: string) {
    if (!this.rows.some((r) => r.id === id)) return false;
    this.rows = this.rows.filter((r) => r.id !== id);
    return true;
  }

  /** Baseline the terminal before POST. A replay may include older, identical prompts. */
  typing(item: Queued, view: LaneView) {
    if (awaitingChecks(this.rows)) return false;
    if (!this.rows.length) {
      this.after = view.conv.turns.at(-1)?.key ?? undefined;
      this.seen.clear();
      for (const turn of view.conv.turns) for (const prompt of prompts(turn)) this.seen.add(prompt.key);
    }
    this.add({ id: item.id, text: item.text, paths: item.attachments.map((a) => a.path), terminal: true, sending: true });
    return true;
  }

  /** A fast echo can precede HTTP. A lost reply must neither erase the command nor replay it. */
  settle(id: string, unconfirmed?: string) {
    if (!this.rows.some((row) => row.id === id)) return true;
    this.rows = this.rows.map((row) => row.id === id ? { ...row, sending: false, unconfirmed } : row);
    return !unconfirmed;
  }

  /** Each new keyed occurrence can retire just one matching command, even after replay. */
  transcript(view: LaneView) {
    if (!this.rows.length || !view.loaded) return;
    const turns = view.conv.turns;
    const start = this.after ? Math.max(0, turns.findLastIndex((t) => t.key === this.after)) : 0;
    for (let i = start; i < turns.length; i++) {
      for (const { key, text } of prompts(turns[i])) {
        if (this.seen.has(key)) continue;
        this.seen.add(key);
        this.after = turns[i].key ?? undefined;
        const row = this.rows.find((r) => r.terminal && matches(r, text));
        if (row) this.shown(row.id);
      }
    }
    if (!this.rows.length) this.seen.clear();
  }
}
