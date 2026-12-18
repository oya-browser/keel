// What a tool call looks like in the chat, from its input alone: an edit as a diff, a write as
// the file, a todo list as a checklist, a command as the command. The decoders already name every
// agent's tools the same (`Bash`, `Edit`, `Write` for Claude, Codex and Antigravity alike), so this
// is one reading for all three; any field missing falls back to the raw input rather than a guess.
import { mcpDisplay } from "./mcp-display";
import type { Prepared } from "./git";

import { textEdit } from "./edit-preview";
export { DIFF_ROWS } from "./edit-lines";

export type ToolView =
  | { kind: "diff"; path: string; rows: Prepared["rows"]; adds: number; dels: number }
  | { kind: "todos"; todos: { text: string; status: string }[] }
  | { kind: "command"; command: string }
  | { kind: "raw" };

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** How to draw a call, or `raw` for the JSON when its input is not the shape this knows. */
export function toolView(tool: string, input: Record<string, unknown> | undefined): ToolView {
  if (!input) return { kind: "raw" };
  const path = str(input.file_path) ?? str(input.path) ?? str(input.TargetFile) ?? "";
  const edit = textEdit(tool, input);
  if (edit) return { kind: "diff", path, ...edit };
  if (tool === "TodoWrite" && Array.isArray(input.todos)) {
    return { kind: "todos", todos: (input.todos as Record<string, unknown>[]).map((t) => ({ text: str(t.content) ?? str(t.activeForm) ?? "", status: str(t.status) ?? "pending" })) };
  }
  if (tool === "Bash" && str(input.command)) return { kind: "command", command: input.command as string };
  return { kind: "raw" };
}

/** Plain verbs for what a tool did, for people who never learned the tool names. */
const VERBS: Record<string, string> = {
  Bash: "Ran", Edit: "Edited", MultiEdit: "Edited", Write: "Created", Read: "Read", NotebookEdit: "Edited",
  Grep: "Searched for", Glob: "Looked for", WebFetch: "Opened", WebSearch: "Searched the web for",
  TodoWrite: "Updated the plan", Agent: "Asked a helper", Task: "Asked a helper", AskUserQuestion: "Asked you",
  ExitPlanMode: "Proposed a plan", Skill: "Used",
};
const base = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

// Only shorten a single, literal script argument in a preview. Keep uncertain quoting,
// additional arguments and custom shells intact. The expanded command always uses toolView.
const SYSTEM_SCRIPT = /^(?:\/bin\/sh|(?:\/usr)?\/bin\/(?:bash|zsh)) -l?c (?:'([^']+)'|"([^"$`\\]+)"|([\w./:@,+%=-]+))$/;

function commandPreview(command: string): string {
  const match = SYSTEM_SCRIPT.exec(command);
  if (!match) return command;
  const [, singleQuoted, doubleQuoted, plain] = match;
  return singleQuoted ?? doubleQuoted ?? plain;
}

/** One line for a call: a verb a person reads without knowing the agent's tools, and what it was
 *  done to — a file by its name, a command as typed. Unknown tools keep their own name. */
export function describe(tool: string, subject: string, input: Record<string, unknown> | undefined): { verb: string; object: string } {
  const verb = VERBS[tool];
  if (!verb) {
    const mcp = mcpDisplay(tool, subject);
    return { verb: mcp?.label ?? tool, object: mcp?.target ?? subject };
  }
  if (tool === "Bash") return { verb, object: commandPreview(str(input?.command) || subject) };
  if (tool === "TodoWrite" || tool === "ExitPlanMode") return { verb, object: "" };
  const path = str(input?.file_path) ?? str(input?.path) ?? str(input?.notebook_path);
  if (path && ["Edit", "MultiEdit", "Write", "Read", "NotebookEdit"].includes(tool)) return { verb, object: base(path) };
  return { verb, object: subject };
}

/** The success icon needs the same spoken feedback as the visible state labels. */
export const STATE_WORDS: Record<string, string> = { running: "Running", ok: "Succeeded", failed: "Failed", interrupted: "Stopped" };
