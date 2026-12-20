// One ordered list per lane. Write the exact submission before POST so a lost response,
// page reload or background suspension can never turn that request into a second turn.
import { validOptions } from "./chat-options";
import { steerTurn, type SteerResult } from "./steer";
import { Previews } from "./previews";
import type { Api } from "./api";
import type { Attached, LaneInfo, Open, Queued } from "./controller";
import type { Attempt, LaneStorage } from "./work";

/** A late acceptance may clear only the same text and the same uploaded pictures. */
export interface Draft {
  text: string;
  paths: string[];
}

/** Comparing the text alone loses newly attached pictures, including picture-only messages. */
export function matchesDraft(receipt: Draft, text: string, pictures: Attached[]) {
  return receipt.text === text && receipt.paths.length === pictures.length &&
    pictures.every((p, i) => receipt.paths[i] === p.path);
}

interface Delivery {
  id: string;
  running: boolean;
}

function options(open: Open, lane: LaneInfo, choice: Queued["options"]): Attempt {
  const session = open.view.session ?? (lane.known ? lane.session : undefined);
  return { provider: lane.agent, wt: lane.wt, model: choice?.model ?? lane.model, effort: choice?.effort ?? lane.effort, session };
}

function body(item: Queued, lane: string, a: Attempt) {
  const prompt = item.text.trim() ? item.text : "See the attached picture.";
  const { provider, session, wt, model, effort } = a;
  const attachments = item.attachments.map(({ path, name, mime }) => ({ path, name, mime }));
  return { id: item.id, lane, prompt, attachments, mode: "acceptEdits", provider, session, wt, model, effort, auto_commit: true };
}

/** Give Home an independent summary without changing what counts as a pending approval. */
export function deliveryLine(rows: Queued[]) {
  const pending = rows;
  const failed = pending.filter((q) => q.failed).length;
  const queued = pending.length - failed;
  return [queued && `${queued} queued`, failed && `${failed} unconfirmed`].filter(Boolean).join(" · ");
}

/** A fresh lane gets a separate outbox even when another project uses the same lane ID. */
export class Outbox {
  queued: Queued[] = [];
  previews = new Previews();
  sending = false;
  failed?: string;
  storageFailed = false;
  private target = "";
  private waiting?: string;
  private folding = false;
  private acknowledge?: () => void;

  constructor(private disk: LaneStorage) {
    try {
      const saved = disk.read();
      if (saved) {
        this.target = saved.target;
        this.queued = saved.queued;
        this.previews = new Previews(saved.receipts);
      }
    } catch { this.storageFailed = true; }
  }

  /** Reload a stale snapshot only while no request is awaiting its response here. */
  get stale() { return !this.sending && this.disk.changed(); }

  /** Keep subsequent messages behind the previous receipt even when HTTP wins the race. */
  get busy() { return !!this.waiting || this.folding; }

  /** A receipt is observed before its running/idle state is painted. Never drain the
   * next row against the previous paint, including when HTTP is still outstanding. */
  painted() { this.folding = false; }

  private update(queued: Queued[], authoritative = false) {
    this.storageFailed = !this.disk.write({ target: this.target, queued, receipts: this.previews.receipts() });
    if (!this.storageFailed || authoritative) this.queued = queued;
    return !this.storageFailed;
  }

  /** A changed checkout or agent needs confirmation before queued work may continue. */
  bind(target: string, lane: LaneInfo, unassigned?: string) {
    const attempt = this.queued[0]?.attempt;
    const promoted = this.target === unassigned && (!attempt?.session || attempt.session === lane.session);
    const changed = (this.target !== target && !promoted) ||
      (attempt && (attempt.provider !== lane.agent || attempt.wt !== lane.wt));
    this.target = target;
    if (!changed) {
      if (promoted && (this.queued.length || this.previews.rows.length)) this.update(this.queued, true);
      return;
    }
    this.waiting = undefined;
    const hadReceipts = this.previews.receipts().length;
    this.previews = new Previews();
    if (this.queued.length || hadReceipts) {
      // The new journal may still contain the old receipt. Keep its ID and payload
      // until replay finishes and someone deliberately retries in the new destination.
      const held = this.queued.map((q) => ({ ...q, failed: true, changed: true as const }));
      this.update(held, true);
    }
  }

  /** Sending later is safe only if the message really made it into the queue. */
  enqueue(item: Queued) {
    return this.update([...this.queued, item]);
  }

  /** Journal replay precedes catch-up, so a matching receipt retires a restored POST first. */
  accept(id: string) {
    this.folding = true;
    if (this.waiting === id) this.waiting = undefined;
    const first = this.queued[0];
    if (!first?.attempt || first.id !== id) return;
    this.failed = undefined;
    this.previews.accepted(first);
    this.update(this.queued.slice(1), true);
    this.acknowledge?.();
    return { text: first.text, paths: first.attachments.map((a) => a.path) };
  }

  /** A transcript can retire a receipt without releasing any unrelated pending sends. */
  shown(id: string) {
    if (this.previews.shown(id)) this.update(this.queued, true);
  }

  /** Removing a failed head allows the next message to run. Only remove the requested ID. */
  remove(id: string) {
    if (this.update(this.queued.filter((item) => item.id !== id)) && !this.queued[0]?.failed) this.failed = undefined;
  }

  /** Confirm only the head. A different destination is a new submission, never a reused ID. */
  retry(id: string, uuid: () => string) {
    const first = this.queued[0];
    if (!first?.failed || first.steerAfter !== undefined || first.id !== id || (first.changed && first.attachments.length)) return;
    const next = { ...first, attempt: first.changed ? undefined : first.attempt, id: first.changed ? uuid() : id, changed: undefined, failed: false };
    this.update([next, ...this.queued.slice(1)]);
  }

  /** Consume one matching journal occurrence. Later identical sends must skip it on replay. */
  steered(seq: number, text: string) {
    const matches = (r: { steerAfter?: number; text: string }) =>
      r.steerAfter !== undefined && seq > r.steerAfter && text.trim() === r.text.trim();
    const prior = this.previews.rows.find(matches);
    const first = this.queued[0];
    if (prior) {
      this.previews.shown(prior.id);
      for (const row of this.previews.rows) if (matches(row)) row.steerAfter = seq;
      if (first && matches(first)) first.steerAfter = seq;
      this.update(this.queued, true);
    } else if (first && !first.changed && matches(first)) {
      this.failed = undefined;
      this.update(this.queued.slice(1), true);
      this.acknowledge?.();
    }
  }

  /** Save the request before POST, but never let a lost steer fall into the normal sender. */
  async steer(api: Api, open: Open, item: Queued, saved: () => void): Promise<SteerResult> {
    const pending = { ...item, steerAfter: open.view.cursor };
    if (this.queued.length || !this.update([pending])) return "blocked";
    saved();
    let echoed = false;
    const observed = new Promise<SteerResult>((resolve) => {
      this.acknowledge = () => { echoed = true; resolve("accepted"); };
    });
    const result = await Promise.race([observed, steerTurn(api, open, item.text)]);
    this.acknowledge = undefined;
    if (echoed) return "accepted";
    if (this.queued[0] !== pending) return "uncertain";
    if (result === "accepted") this.previews.accepted(pending);
    this.update(result === "uncertain" ? [{ ...pending, failed: true }] : [], true);
    return result;
  }

  /** Persist a prepared request before sending. On restart any attempted request requires
   * an explicit retry with the original options, even if defaults have since changed. */
  async submit(api: Api, open: Open, lane: LaneInfo, item: Queued) {
    const attempt = item.attempt ?? options(open, lane, item.options);
    const first = { ...item, attempt };
    const rest = this.queued.filter((q) => q.id !== first.id);
    if (item.options && !validOptions(item.options, lane.agent, attempt.model)) {
      this.failed = "These options no longer match the lane. Remove the message and choose new options.";
      this.update([{ ...item, failed: true }, ...rest], true);
      return false;
    }
    if (!this.update([first, ...rest])) return false;
    this.waiting = first.id;
    let acknowledged = false;
    const seen = new Promise<void>((resolve) => {
      this.acknowledge = () => { acknowledged = true; resolve(); };
    });
    try {
      const post = api.post<Delivery>(`/p/${open.project}/api/chat/send`, body(first, open.lane, attempt));
      const reply = await Promise.race([seen, post]);
      if (acknowledged) return true;
      if (reply?.id !== first.id || this.queued[0] !== first) throw new Error("Unexpected receipt");
      if (reply.running === false) this.waiting = undefined;
      this.previews.accepted(first);
      this.update(rest, true);
      return true;
    } catch (why) {
      if (acknowledged) return true;
      this.waiting = undefined;
      if (this.queued[0] === first) this.update([{ ...first, failed: true }, ...rest], true);
      throw why;
    } finally {
      this.acknowledge = undefined;
    }
  }
}
