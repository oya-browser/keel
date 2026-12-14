// A lane row's count of uncommitted files: a finished lane whose work was never committed.

/** Most uncommitted files drawn as a number; past it, `99+`. */
const DIRTY_SHOWN = 99;

/** A lane's uncommitted files, so a finished lane whose work was never committed is seen. */
export function Dirty({ count, branch }: { count: number; branch?: string }) {
  const files = `${count} uncommitted file${count === 1 ? "" : "s"}`;
  const where = branch ? ` on keel/${branch}` : " in the project's working tree — shared with other lanes";
  return (
    <span className="lane-dirty" title={files + where}>
      <span aria-hidden>{count > DIRTY_SHOWN ? `${DIRTY_SHOWN}+` : count} uncommitted</span>
      <span className="sr-only">, {files}</span>
    </span>
  );
}
