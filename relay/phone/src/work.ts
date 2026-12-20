// Only a paired phone owns these records. Terminal keystrokes, approvals and image bytes
// never enter storage. An interrupted POST is restored as unconfirmed, never as unsent.
import { validOptions } from "./chat-options";
import { MAX_VISIBLE, type Receipt } from "./previews";
import type { Attached, Queued } from "./controller";

const DRAFT = "oya-factory.draft.";
const BOX = "oya-factory.outbox.";
const VERSION = 1;
const MAX_MESSAGES = 100;
const MAX_CHARS = 512 * 1024;
const MAX_ATTACHMENTS = 32;
const ID = /^[\w-]{1,128}$/;
const PHOTO = /^\.keel\/attachments\/\d+-[\w.-]+$/;

/** Private browsing can throw on property access, before any getItem call. */
export function phoneStorage(): Storage | null {
  try { return localStorage; } catch { return null; }
}

/** One pairing per origin. On replacement, discard only the phone's unfinished work. */
export function eraseWork(storage: Storage) {
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (key?.startsWith(DRAFT) || key?.startsWith(BOX)) storage.removeItem(key);
  }
}

/** Preserve existing drafts while upgrading an older pairing with no device identifier. */
export function upgradeDrafts(storage: Storage, computer: string, device: string) {
  const prefix = DRAFT + JSON.stringify([computer, null]).slice(0, -1) + ",";
  const next = DRAFT + JSON.stringify([computer, device]).slice(0, -1) + ",";
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    if (!key?.startsWith(prefix)) continue;
    const to = next + key.slice(prefix.length);
    if (!storage.getItem(to)) storage.setItem(to, storage.getItem(key) ?? "");
    storage.removeItem(key);
  }
}

/** The only variable execution options a phone may restore. Rebuild the rest from
 * the current lane and the fixed mobile request shape, never a stored URL or command. */
export interface Attempt {
  provider: string;
  wt?: string;
  model?: string;
  effort?: string;
  session?: string;
}

/** A destination binds the entire ordered list. A changed destination pauses every row. */
export interface Saved {
  target: string;
  queued: Queued[];
  receipts?: Receipt[];
}

function photo(a: Attached) {
  return typeof a.path === "string" && PHOTO.test(a.path) && !a.path.includes("..") &&
    typeof a.name === "string" && a.mime === "image/jpeg";
}

function cursor(value: unknown) {
  return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

function message(q: Queued, i: number) {
  if (typeof q.id !== "string" || !ID.test(q.id) || typeof q.text !== "string" || "handed" in q ||
    !Array.isArray(q.attachments) || q.attachments.length > MAX_ATTACHMENTS || !q.attachments.every(photo) ||
    (!q.text.trim() && !q.attachments.length)) return false;
  if (q.failed !== undefined && typeof q.failed !== "boolean") return false;
  if (q.changed !== undefined && (q.changed !== true || !q.failed)) return false;
  if (!cursor(q.steerAfter) || (q.steerAfter !== undefined && (i !== 0 || q.attachments.length || q.attempt))) return false;
  if (q.options !== undefined && (q.steerAfter !== undefined || !validOptions(q.options))) return false;
  const a = q.attempt;
  return a === undefined || (i === 0 && typeof a.provider === "string" &&
    [a.wt, a.session, a.model, a.effort].every((s) => s === undefined || typeof s === "string"));
}

// An older page ignores unknown options. Mark unsent choices as held on disk so it
// cannot drain them automatically with defaults. Only this page knows how to release them.
function stored(row: Queued) {
  if (row.steerAfter !== undefined) return { ...row, failed: true };
  return row.options && !row.attempt && !row.failed ? { ...row, failed: true, pendingOptions: true } : row;
}

function restored(row: Queued & { pendingOptions?: boolean }): Queued {
  const { pendingOptions, ...next } = row;
  if (next.attempt || next.steerAfter !== undefined) next.failed = true;
  else if (pendingOptions === true && next.options && !next.changed) delete next.failed;
  return next;
}

function decode(raw: string): Saved {
  if (raw.length > MAX_CHARS) throw Error();
  const record = JSON.parse(raw);
  const rows: Queued[] = record.queued;
  if (record.version !== VERSION || typeof record.target !== "string" || !Array.isArray(rows) ||
      rows.length > MAX_MESSAGES || !rows.every(message) || new Set(rows.map((q) => q.id)).size !== rows.length) throw Error();
  const receipts = record.receipts;
  if (receipts !== undefined && (!Array.isArray(receipts) || receipts.length > MAX_VISIBLE ||
      !receipts.every((r) => typeof r.id === "string" && ID.test(r.id) && typeof r.text === "string" && cursor(r.steerAfter) && !("terminal" in r)) ||
      new Set([...rows, ...receipts].map((r) => r.id)).size !== rows.length + receipts.length)) throw Error();
  return { target: record.target, receipts, queued: rows.map(restored) };
}

/** One snapshot per lane. Compare the last read value so a stale tab cannot resurrect
 * a cleared message, or overwrite another tab's new work. */
export class LaneStorage {
  private previous: string | null = null;
  private readonly key: string;

  constructor(private storage: Storage | null | undefined, scope: string, private active: () => boolean) {
    this.key = BOX + scope;
  }

  /** Invalid snapshots are never sent. Report the damaged record to the composer. */
  read(): Saved | undefined {
    this.previous = this.storage?.getItem(this.key) ?? null;
    return this.previous === null ? undefined : decode(this.previous);
  }

  /** Inactive lists may have been edited by another tab during a poll. */
  changed() {
    try { return !!this.storage && this.storage.getItem(this.key) !== this.previous; }
    catch { return false; }
  }

  /** Save before handing a message to the network or clearing the draft. */
  write(snapshot: Saved): boolean {
    if (!this.active() || snapshot.queued.length > MAX_MESSAGES) return false;
    if (this.storage === undefined) return true; // The in-memory demo.
    try {
      if (!this.storage || this.storage.getItem(this.key) !== this.previous) return false;
      // Older tabs only understand "failed" and would drain a pending steer as a new turn.
      const queued = snapshot.queued.map(stored);
      const raw = queued.length || snapshot.receipts?.length ? JSON.stringify({ version: VERSION, ...snapshot, queued }) : null;
      if (raw && (raw.length > MAX_CHARS || !snapshot.queued.every(message))) return false;
      if (raw) this.storage.setItem(this.key, raw);
      else this.storage.removeItem(this.key);
      this.previous = raw;
      return true;
    } catch { return false; }
  }
}

/** Keep a failed write in memory across navigation, without claiming it survived a restart. */
export class Drafts {
  private edited = new Map<string, string>();

  constructor(private storage?: Storage | null, private active = () => true) {}

  /** Prefer a newer in-memory edit when the last disk write failed. */
  read(scope: string) {
    if (!this.active()) return "";
    try { return this.edited.get(scope) ?? this.storage?.getItem(DRAFT + scope) ?? ""; }
    catch { return ""; }
  }

  /** Old versions stored a lane ID alone. Never show or send that text without asking. */
  legacy(lane: string) {
    if (!this.active() || !ID.test(lane)) return false;
    try { return !!this.storage?.getItem(DRAFT + lane); }
    catch { return false; }
  }

  /** Move a legacy draft only on request, only to an empty draft, and only after saving. */
  restore(scope: string, lane: string) {
    if (!this.legacy(lane) || this.read(scope)) return;
    try {
      const key = DRAFT + lane;
      const text = this.storage?.getItem(key);
      if (text && JSON.parse(scope).at(-1) === lane && this.write(scope, text)) {
        this.storage?.removeItem(key);
        return text;
      }
    } catch { return; }
  }

  /** The caller shows an inline warning when the phone cannot keep the draft. */
  write(scope: string, value: string) {
    if (!this.active()) return false;
    this.edited.set(scope, value);
    try {
      if (value) this.storage?.setItem(DRAFT + scope, value);
      else this.storage?.removeItem(DRAFT + scope);
      if (this.storage === null) return false;
      if (this.storage) this.edited.delete(scope);
      return true;
    } catch { return false; }
  }
}
