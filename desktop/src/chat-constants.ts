// Interaction bounds and runtime capabilities shared by Chat on the desktop and phone.
/** Only continuous runtimes can accept text inside an active turn. Unknown agents queue it. */
export function supportsSteering(agent: string): boolean {
  return agent === "claude" || agent === "codex";
}

export const FILE_DRAG_THRESHOLD = 6;
export const FILE_DRAG_PREVIEW_OFFSET = 12;
export const MAX_FILE_REFERENCES = 32;
