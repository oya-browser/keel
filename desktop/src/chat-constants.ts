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
