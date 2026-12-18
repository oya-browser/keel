// Display only the change recorded by the provider. No file or Git reads during replay.
import { MAX_ACTIVITY_PREVIEW } from "./chat-constants";

/** A short glance remains visible even when the call's original data is collapsed. */
export const GLANCE_ROWS = 3;
/** Retain a bounded number of rows even for a generated file or a large deletion. */
export const DIFF_ROWS = 400;
const MAX_SOURCE_CHARS = 1024 * 1024;
const MAX_SEGMENTS = 50_000;

/** Missing source positions stay blank. A replacement fragment rarely starts on line one. */
export interface EditLine {
  kind: "ctx" | "add" | "del" | "hunk";
  old: number | null;
  new: number | null;
  text: string;
}

/** The totals describe the input, even when only its first rows fit the details panel. */
export interface EditLines {
  rows: EditLine[];
  adds: number;
  dels: number;
  clipped: boolean;
}

/** Each file has its own totals. Separators and context never contribute to those totals. */
export function emptyLines(): EditLines {
  return { rows: [], adds: 0, dels: 0, clipped: false };
}

function push(out: EditLines, kind: EditLine["kind"], text: string, old: number | null, next: number | null) {
  // A provider can include hundreds of unchanged lines before the first replacement.
  if (!out.adds && !out.dels && out.rows.length >= DIFF_ROWS - GLANCE_ROWS) {
    out.rows = out.rows.slice(-GLANCE_ROWS);
    out.clipped = true;
  }
  if (kind === "add") out.adds++;
  if (kind === "del") out.dels++;
  if (out.rows.length >= DIFF_ROWS) { out.clipped = true; return; }
  if (text.length > MAX_ACTIVITY_PREVIEW) {
    text = text.slice(0, MAX_ACTIVITY_PREVIEW).replace(/[\uD800-\uDBFF]$/, "") + "…";
    out.clipped = true;
  }
  out.rows.push({ kind, old, new: next, text });
}

const lines = (text: string) => text ? text.replace(/\r?\n$/, "").split(/\r?\n/, MAX_SEGMENTS + 1) : [];
const position = (base: number | null, index: number) => base === null ? null : base + index;

/** Trim matching edges before limiting the display, or a late edit looks like an unchanged file. */
export function replacement(out: EditLines, before: string, after: string, start: number | null = null): boolean {
  if (before.length + after.length > MAX_SOURCE_CHARS) return false;
  const a = lines(before), b = lines(after);
  if (a.length > MAX_SEGMENTS || b.length > MAX_SEGMENTS) return false;
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  if (head === a.length && head === b.length) return true;
  if (out.rows.length) push(out, "hunk", "…", null, null);
  for (let i = Math.max(0, head - GLANCE_ROWS); i < head; i++)
    push(out, "ctx", a[i], position(start, i), position(start, i));
  for (let i = head; i < a.length - tail; i++) push(out, "del", a[i], position(start, i), null);
  for (let i = head; i < b.length - tail; i++) push(out, "add", b[i], null, position(start, i));
  for (let i = 0; i < Math.min(tail, GLANCE_ROWS); i++)
    push(out, "ctx", b[b.length - tail + i], position(start, a.length - tail + i), position(start, b.length - tail + i));
  return true;
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/;
const META = /^(?:diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |rename (?:from|to) )/;
const LINE_KIND = new Map<string, EditLine["kind"]>([[" ", "ctx"], ["+", "add"], ["-", "del"]]);

function offsets(header: RegExpExecArray) {
  const old = Number(header[1]), left = Number(header[2] ?? 1);
  const next = Number(header[3]), right = Number(header[4] ?? 1);
  if ((!old && left) || (!next && right) || ![old + left, next + right].every(Number.isSafeInteger)) return;
  return { old, left, next, right };
}

/** Only numbered, complete hunks establish file offsets. Header-looking source lines inside
 * a hunk are ordinary code, including lines beginning with three plus or minus signs. */
export function unified(text: string): EditLines | undefined {
  if (!text || text.length > MAX_SOURCE_CHARS) return;
  const patch = lines(text);
  if (patch.length > MAX_SEGMENTS) return;
  const out = emptyLines();
  let old = 0, next = 0, left = 0, right = 0, started = false;
  for (const line of patch) {
    const header = HEADER.exec(line);
    if (header) {
      if (left || right) return;
      const range = offsets(header);
      if (!range) return;
      ({ old, next, left, right } = range);
      started = true;
      push(out, "hunk", line, null, null);
    } else if (line !== "\\ No newline at end of file") {
      if (!started && META.test(line)) continue;
      const kind = LINE_KIND.get(line[0]);
      if (!started || !kind) return;
      if (kind !== "add" && --left < 0) return;
      if (kind !== "del" && --right < 0) return;
      push(out, kind, line.slice(1), kind === "add" ? null : old++, kind === "del" ? null : next++);
    }
  }
  return started && !left && !right && out.adds + out.dels ? out : undefined;
}

const changed = (r: EditLine) => r.kind === "add" || r.kind === "del";

/** Spend the remaining row budget on changed lines before hunk headers and context. */
export function fitRows(lines: EditLines, limit: number) {
  if (lines.rows.length <= limit) return;
  const first = lines.rows.findIndex(changed);
  const start = first + GLANCE_ROWS > limit ? first : 0;
  lines.rows = lines.rows.slice(start, start + limit);
  lines.clipped = true;
}

/** Prefer changed lines over hunk headers and leading context in the closed view. */
export function glance(rows: EditLine[]): EditLine[] {
  const first = rows.findIndex(changed);
  if (first === -1) return [];
  const start = first > 0 && rows[first - 1].kind === "ctx" && rows[first + GLANCE_ROWS - 1]?.kind !== "add" ? first - 1 : first;
  return rows.slice(start, start + GLANCE_ROWS).filter((r) => r.kind !== "hunk");
}
