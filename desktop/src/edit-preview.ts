// Normalize provider edit data for both Chat renderers without consulting the current worktree.
import { DIFF_ROWS, GLANCE_ROWS, emptyLines, fitRows, replacement, unified, type EditLines } from "./edit-lines";
import type { Call } from "./reduce";

type Input = Record<string, unknown>;
const object = (value: unknown): Input | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Input : undefined;
const string = (value: unknown) => typeof value === "string" ? value : undefined;
const MAX_EDITS = 100;
/** Keep a bulk operation short in the transcript. Details retain the entire original input. */
export const GLANCE_FILES = 4;

/** A named file can survive replay even when the patch did not. */
export interface FileEdit {
  path: string;
  verb: "Added" | "Deleted" | "Renamed" | "Edited" | "Wrote";
  lines?: EditLines;
}

function singleEdit(out: EditLines, item: Input) {
  const before = string(item.old_string ?? item.old_text ?? item.TargetContent ?? item.OldString);
  const after = string(item.new_string ?? item.new_text ?? item.ReplacementContent ?? item.NewString);
  const start = item.StartLine;
  const known = typeof start === "number" && Number.isSafeInteger(start) && start > 0;
  return before !== undefined && after !== undefined && replacement(out, before, after, known ? start : null);
}

/** Claude Code and Antigravity both record replacement fragments, sometimes several per call. */
export function textEdit(tool: string, input: Input): EditLines | undefined {
  const out = emptyLines();
  if (tool === "Write") {
    const text = string(input.content ?? input.CodeContent ?? input.Content);
    return text !== undefined && replacement(out, "", text, 1) ? out : undefined;
  }
  if (tool !== "Edit" && tool !== "MultiEdit") return;
  const edits = input.edits ?? input.ReplacementChunks ?? [input];
  if (!Array.isArray(edits) || !edits.length || edits.length > MAX_EDITS) return;
  for (const value of edits) {
    const part = object(value);
    if (!part || !singleEdit(out, part)) return;
  }
  return out;
}

function codexFile(path: string, entry: Input): FileEdit {
  const kind = object(entry.kind) ?? entry;
  const operation = string(entry.kind) ?? string(kind.type);
  const target = string(kind.move_path ?? kind.movePath ?? entry.move_path);
  const patch = string(entry.diff ?? entry.unified_diff ?? entry.unifiedDiff);
  const added = operation === "add", deleted = operation === "delete";
  if (added || deleted) {
    // Codex reports the entire file for additions and deletions, a unified diff for updates.
    const source = string(entry.content) ?? patch;
    const lines = emptyLines();
    const parsed = source !== undefined && replacement(lines, deleted ? source : "", added ? source : "", 1);
    return { path, verb: added ? "Added" : "Deleted", lines: parsed ? lines : undefined };
  }
  return { path: target ? path + " → " + target : path, verb: target ? "Renamed" : "Edited",
    lines: patch ? unified(patch) : undefined };
}

// Reserve a preview for later files even if the first patch consumes the rest of the panel.
function codexFiles(changes: Input | unknown[]) {
  const array = Array.isArray(changes);
  const entries = Object.keys(changes);
  const files: FileEdit[] = [];
  let remaining = DIFF_ROWS;
  for (const key of entries.slice(0, MAX_EDITS)) {
    const entry = object((changes as Input)[key]);
    const path = array ? string(entry?.path) : key;
    if (!path) continue;
    const file = codexFile(path, entry ?? {});
    if (file.lines) {
      const reserve = (Math.min(entries.length, MAX_EDITS) - files.length - 1) * GLANCE_ROWS;
      fitRows(file.lines, remaining - reserve);
      remaining -= file.lines.rows.length;
    }
    files.push(file);
  }
  return { files, missing: entries.length - files.length };
}

function recorded(call: Call | undefined, paths: string[]) {
  const input = call?.input ?? {};
  const changes = Array.isArray(input.changes) ? input.changes : object(input.changes);
  if (changes) {
    const result = codexFiles(changes);
    if (result.files.length) return result;
  }
  const files: FileEdit[] = [];
  const path = string(input.file_path ?? input.path ?? input.TargetFile ?? input.notebook_path);
  const names = path ? [path] : paths.length ? paths : call?.subject && call.subject !== "fileChange" ? [call.subject] : [];
  const verb = call?.tool === "Write" ? "Wrote" : "Edited";
  for (const name of names.slice(0, MAX_EDITS)) {
    files.push({ path: name, verb, lines: call && names.length === 1 ? textEdit(call.tool, input) : undefined });
  }
  return { files, missing: names.length - files.length };
}

const ATTEMPT = { running: "Editing…", failed: "Edit failed", interrupted: "Edit stopped" };

/** A failed patch describes an attempt. An older path record cannot establish success or totals. */
export function editPreview(call?: Call, legacy?: string[]) {
  const { files, missing } = recorded(call, call?.writes ?? legacy ?? []);
  const count = files.length + missing;
  const proposed = !!call && call.state !== "ok";
  const verb = !call ? "Recorded" : call.state !== "ok" ? ATTEMPT[call.state] :
    !count ? "File change" : count === 1 ? files[0].verb : "Edited";
  const totals = !missing && files.length && files.every((file) => file.lines)
    ? files.reduce((t, file) => ({ adds: t.adds + file.lines!.adds, dels: t.dels + file.lines!.dels }), { adds: 0, dels: 0 })
    : undefined;
  return { files, missing, count, proposed, verb, totals };
}
