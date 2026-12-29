// Interaction bounds and runtime capabilities shared by Chat on the desktop and phone.
/** Only continuous runtimes can accept text inside an active turn. Unknown agents queue it. */
export function supportsSteering(agent: string): boolean {
  return agent === "claude" || agent === "codex";
}

export const FILE_DRAG_THRESHOLD = 6;
export const FILE_DRAG_PREVIEW_OFFSET = 12;
export const MAX_FILE_REFERENCES = 32;
/** Match Virtuoso's visual threshold without snapping an upward gesture back to the tail. */
export const CHAT_BOTTOM_TOLERANCE = 4;
/** More than a wide display's single line, even when the script includes a whole file. */
export const MAX_ACTIVITY_PREVIEW = 512;
/** Both turn and check start times are displayed with one-second resolution. */
export const CHAT_CLOCK_TICK_MS = 1000;
/** Failed reads can miss the final event. Share the chat reconnect delay and cap across readers. */
export const READ_RETRY_FIRST_MS = 1500;
export const READ_RETRY_CEILING_MS = 30_000;

/** The interactive CLI's double interrupt and the longest wait for either kind of exit. */
export const EXIT_INTERRUPT_MS = 200;
export const TERMINAL_EXIT_MS = 10_000;
/** Let the agent accept one queued paste before submitting the next. */
export const TERMINAL_QUEUE_GAP_MS = 500;
/** Reserved text control for the owning agent socket. PTY keystrokes are binary. */
export const CLOSE_AGENT = "\0close,agent";

/** Keep the names and wire values identical for the two Chat composers. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export const EFFORT_LABEL: Record<Effort, string> = {
  low: "Quick", medium: "Balanced", high: "Think hard", xhigh: "Think harder", max: "Think hardest",
};

/** Pass the resolved model (empty for default) to exclude efforts the runner would silently cap. */
export function effortChoices(agent?: string, model?: string): Effort[] {
  if (agent === "antigravity" && model === "") return ["low", "medium", "high"];
  // OpenCode takes the effort as part of the model's name.
  if (agent === "opencode" && model === "") return [];
  return EFFORTS.filter((level) => agent !== "codex" || level !== "max");
}

/** Mirror the two CLI runners’ model formats so a bad ID cannot silently select their default. */
export function modelProblem(model: string, agent?: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9._:/@+[\]-]{0,127}$/i.test(model)) return "Enter a model ID without spaces, up to 128 characters.";
  if (agent === "opencode" && !/^[a-z0-9._:@-]+\/[a-z0-9._:@/-]+$/i.test(model)) return "Enter the provider and model as provider/model.";
  if (agent === "antigravity" && !/^[a-z0-9.-]+$/i.test(model)) return "Use letters, numbers, dots and hyphens for the model ID.";
}

/** Both file pickers leave agent mentions to people who explicitly type them. */
export function suggestFile(path: string): boolean {
  return !/(^|\/)\.claude\/agents\/[^/]+\.md$/i.test(path);
}
