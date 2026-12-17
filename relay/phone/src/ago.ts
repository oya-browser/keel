// Shared relative age for session and change lists without loading the diff view.
const MS = 1000;
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

/** "2h ago", from seconds since the epoch. */
export function ago(when: number, now = Date.now() / MS): string {
  const seconds = Math.max(0, now - when);
  if (seconds < MINUTE) return "just now";
  if (seconds < HOUR) return `${Math.floor(seconds / MINUTE)}m ago`;
  if (seconds < DAY) return `${Math.floor(seconds / HOUR)}h ago`;
  return `${Math.floor(seconds / DAY)}d ago`;
}
